import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { extractSilanProjectMonogram } from "@t3tools/client-runtime/state/silan";
import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanStreamEvent } from "@t3tools/contracts/silan/protocol";
import type {
  SilanListSpacesInput,
  SilanListSpacesResult,
  SilanSpaceEntry,
  SilanSpaceReadError,
  SilanSpaceStatus,
} from "@t3tools/contracts/silan/spaces";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { connectionAtomRuntime } from "../../connection/runtime";
import { useEnvironmentQuery } from "../../state/query";

const CONFIRMED_SPACE_STATUSES: ReadonlyArray<SilanSpaceStatus> = [
  "active",
  "paused",
  "completed",
  "abandoned",
];

const manualSpacesRevisionAtom = Atom.family((_environmentId: EnvironmentId) => Atom.make(0));

function reduceSpacesStreamRevision(revision: number, event: SilanStreamEvent): number {
  if (event.type === "spacesChanged" || (event.type === "snapshot" && event.reset)) {
    return event.sequence;
  }
  return revision;
}

const spacesStreamAtom = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:silan:spaces-stream",
  tag: WS_METHODS.silanSubscribe,
  idleTtlMs: 60_000,
  transform: (events) => events.pipe(Stream.scan(() => 0, reduceSpacesStreamRevision)),
});

const listSpacesRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-list-spaces",
  tag: WS_METHODS.silanListSpaces,
});

interface ListSpacesQueryInput {
  readonly environmentId: EnvironmentId;
  readonly params: SilanListSpacesInput;
}

const silanSpacesListQueryAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:silan:list-spaces",
  staleTimeMs: 15_000,
  idleTtlMs: 5 * 60_000,
  refreshTrigger: ({
    environmentId,
  }: {
    readonly environmentId: EnvironmentId;
    readonly input: ListSpacesQueryInput;
  }) =>
    Atom.make((get) => {
      const manual = get(manualSpacesRevisionAtom(environmentId));
      const streamRev = AsyncResult.getOrElse(
        get(spacesStreamAtom({ environmentId, input: { includeSpaces: true } })),
        () => 0,
      );
      return `${manual}:${streamRev}`;
    }),
  execute: Effect.fn("SilanSpacesClient.listSpaces")(function* (
    queryInput: ListSpacesQueryInput,
  ): Effect.fn.Return<
    SilanListSpacesResult,
    SilanSpaceReadError | Error,
    AtomRegistry.AtomRegistry
  > {
    const registry = yield* AtomRegistry.AtomRegistry;
    const res = yield* Effect.promise(() =>
      runAtomCommand(
        registry,
        listSpacesRpcCommand,
        { environmentId: queryInput.environmentId, input: queryInput.params },
        { reportFailure: false },
      ),
    );
    if (AsyncResult.isSuccess(res)) {
      return res.value;
    }
    return yield* Effect.failCause(res.cause);
  }),
});

/**
 * Extracts a single Space seal character from `title`:
 * prefers the first Chinese (Han) character, falling back to an uppercase
 * initial character only when `title` contains no Han characters.
 */
export function getSilanSpaceMonogram(title: string): string {
  const cleaned = title
    .trim()
    .replace(/^[《「【(["']+|[》」】)\]"']+$/gu, "")
    .trim();
  if (!cleaned) return "空";
  const hanMatch = /\p{Script=Han}/u.exec(cleaned);
  if (hanMatch) {
    return hanMatch[0];
  }
  return extractSilanProjectMonogram(cleaned);
}

export interface SilanSpacesView {
  readonly spaces: ReadonlyArray<SilanSpaceEntry>;
  readonly spacesById: ReadonlyMap<SilanSpaceId, SilanSpaceEntry>;
  readonly isPending: boolean;
  readonly error: string | null;
  readonly refresh: () => void;
}

const emptyStreamAtom = Atom.make(null);

export function useSilanSpaces(environmentId: EnvironmentId | null): SilanSpacesView {
  // Keep subscription mounted while a view reading spaces is mounted.
  useAtomValue(
    environmentId === null
      ? emptyStreamAtom
      : spacesStreamAtom({ environmentId, input: { includeSpaces: true } }),
  );
  const query = useEnvironmentQuery(
    environmentId === null
      ? null
      : silanSpacesListQueryAtom({
          environmentId,
          input: {
            environmentId,
            params: {
              statuses: CONFIRMED_SPACE_STATUSES,
              includeMounts: true,
              limit: 50,
            },
          },
        }),
  );

  const spaces = query.data?.entries ?? [];
  const spacesById = new Map<SilanSpaceId, SilanSpaceEntry>();
  for (const entry of spaces) {
    spacesById.set(entry.id, entry);
  }

  return {
    spaces,
    spacesById,
    isPending: query.isPending && query.data === null,
    error: query.error,
    refresh: query.refresh,
  };
}
