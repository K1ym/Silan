import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import type {
  SilanBotError,
  SilanBotRpcError,
  SilanGetBotRosterInput,
  SilanGetBotRosterResult,
  SilanListBotTemplatesResult,
} from "@t3tools/contracts/silan/bots";
import type { SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { connectionAtomRuntime } from "../../connection/runtime";
import { useEnvironmentQuery } from "../../state/query";
import {
  INITIAL_BOT_STREAM_OVERLAY,
  applyBotStreamOverlayToRoster,
  reduceBotStreamOverlay,
} from "./botState.logic";

const manualRosterRevisionAtom = Atom.family((_environmentId: EnvironmentId) => Atom.make(0));
const manualNoteRevisionAtom = Atom.family((_key: string) => Atom.make(0));

function bumpRosterRevision(
  environmentId: EnvironmentId,
  set: <R, W>(atom: Atom.Writable<R, W>, value: W) => void,
  get: <A>(atom: Atom.Atom<A>) => A,
): void {
  const target = manualRosterRevisionAtom(environmentId);
  set(target, get(target) + 1);
}

function bumpNoteRevision(
  environmentId: EnvironmentId,
  objectId: SilanWorkObjectId,
  set: <R, W>(atom: Atom.Writable<R, W>, value: W) => void,
  get: <A>(atom: Atom.Atom<A>) => A,
): void {
  const key = JSON.stringify([environmentId, objectId]);
  const target = manualNoteRevisionAtom(key);
  set(target, get(target) + 1);
}

const botStreamAtom = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:silan:bot-stream",
  tag: WS_METHODS.silanSubscribe,
  idleTtlMs: 60_000,
  transform: (events) =>
    events.pipe(Stream.scan(() => INITIAL_BOT_STREAM_OVERLAY, reduceBotStreamOverlay)),
});

const getRosterRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-get-bot-roster",
  tag: WS_METHODS.silanGetBotRoster,
});

interface RosterQueryInput {
  readonly environmentId: EnvironmentId;
  readonly params: SilanGetBotRosterInput;
}

const rosterQueryAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:silan:bot-roster",
  staleTimeMs: 15_000,
  idleTtlMs: 5 * 60_000,
  refreshTrigger: ({
    environmentId,
  }: {
    readonly environmentId: EnvironmentId;
    readonly input: RosterQueryInput;
  }) =>
    Atom.make((get) => {
      const manual = get(manualRosterRevisionAtom(environmentId));
      const stream = AsyncResult.getOrElse(
        get(botStreamAtom({ environmentId, input: { includeBots: true } })),
        () => INITIAL_BOT_STREAM_OVERLAY,
      );
      return `${manual}:${stream.structuralRevision}`;
    }),
  execute: Effect.fn("SilanBots.getRoster")(function* (
    queryInput: RosterQueryInput,
  ): Effect.fn.Return<
    SilanGetBotRosterResult,
    SilanBotRpcError | Error,
    AtomRegistry.AtomRegistry
  > {
    const registry = yield* AtomRegistry.AtomRegistry;
    const res = yield* Effect.promise(() =>
      runAtomCommand(
        registry,
        getRosterRpcCommand,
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

const skillNoteQueryAtom = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:silan:bot-skill-note",
  tag: WS_METHODS.silanGetNote,
  staleTimeMs: 5_000,
  idleTtlMs: 2 * 60_000,
  refreshTrigger: ({ environmentId, input }) =>
    Atom.make((get) => {
      const manual = get(manualNoteRevisionAtom(JSON.stringify([environmentId, input.objectId])));
      const rosterBump = get(manualRosterRevisionAtom(environmentId));
      return `${manual}:${rosterBump}`;
    }),
});

const listTemplatesRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-list-bot-templates",
  tag: WS_METHODS.silanListBotTemplates,
});

const templatesQueryAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:silan:bot-templates",
  staleTimeMs: 10 * 60_000,
  idleTtlMs: 30 * 60_000,
  execute: Effect.fn("SilanBots.listTemplates")(function* (
    environmentId: EnvironmentId,
  ): Effect.fn.Return<
    SilanListBotTemplatesResult,
    SilanBotRpcError | Error,
    AtomRegistry.AtomRegistry
  > {
    const registry = yield* AtomRegistry.AtomRegistry;
    const res = yield* Effect.promise(() =>
      runAtomCommand(
        registry,
        listTemplatesRpcCommand,
        { environmentId, input: {} },
        { reportFailure: false },
      ),
    );
    if (AsyncResult.isSuccess(res)) {
      return res.value;
    }
    return yield* Effect.failCause(res.cause);
  }),
});

const createBotFromTemplate = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-create-bot-from-template",
  tag: WS_METHODS.silanCreateBotFromTemplate,
  onSuccess: ({ environmentId }, registry) =>
    Effect.sync(() => {
      bumpRosterRevision(
        environmentId,
        (atom, val) => registry.set(atom, val),
        (atom) => registry.get(atom),
      );
    }),
});

const mutateBot = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-mutate-bot",
  tag: WS_METHODS.silanMutateBot,
  onSuccess: ({ environmentId }, registry) =>
    Effect.sync(() => {
      bumpRosterRevision(
        environmentId,
        (atom, val) => registry.set(atom, val),
        (atom) => registry.get(atom),
      );
    }),
});

const mutateBotCategory = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-mutate-bot-category",
  tag: WS_METHODS.silanMutateBotCategory,
  onSuccess: ({ environmentId }, registry) =>
    Effect.sync(() => {
      bumpRosterRevision(
        environmentId,
        (atom, val) => registry.set(atom, val),
        (atom) => registry.get(atom),
      );
    }),
});

const setProjectGovernance = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-set-project-governance",
  tag: WS_METHODS.silanSetProjectGovernance,
  onSuccess: ({ environmentId }, registry) =>
    Effect.sync(() => {
      bumpRosterRevision(
        environmentId,
        (atom, val) => registry.set(atom, val),
        (atom) => registry.get(atom),
      );
    }),
});

const setSpaceGovernance = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-set-space-governance",
  tag: WS_METHODS.silanSetSpaceGovernance,
  onSuccess: ({ environmentId }, registry) =>
    Effect.sync(() => {
      bumpRosterRevision(
        environmentId,
        (atom, val) => registry.set(atom, val),
        (atom) => registry.get(atom),
      );
    }),
});

const mutateBotGroup = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-mutate-bot-group",
  tag: WS_METHODS.silanMutateBotGroup,
  onSuccess: ({ environmentId }, registry) =>
    Effect.sync(() => {
      bumpRosterRevision(
        environmentId,
        (atom, val) => registry.set(atom, val),
        (atom) => registry.get(atom),
      );
    }),
});

const launchBotThread = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-launch-bot-thread",
  tag: WS_METHODS.silanLaunchBotThread,
  onSuccess: ({ environmentId }, registry) =>
    Effect.sync(() => {
      bumpRosterRevision(
        environmentId,
        (atom, val) => registry.set(atom, val),
        (atom) => registry.get(atom),
      );
    }),
});

const setBotRunnerOverride = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-set-bot-runner-override",
  tag: WS_METHODS.silanSetBotRunnerOverride,
  onSuccess: ({ environmentId }, registry) =>
    Effect.sync(() => {
      bumpRosterRevision(
        environmentId,
        (atom, val) => registry.set(atom, val),
        (atom) => registry.get(atom),
      );
    }),
});

const stopBot = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-stop-bot",
  tag: WS_METHODS.silanStopBot,
  onSuccess: ({ environmentId }, registry) =>
    Effect.sync(() => {
      bumpRosterRevision(
        environmentId,
        (atom, val) => registry.set(atom, val),
        (atom) => registry.get(atom),
      );
    }),
});

const decideBotRequest = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-decide-bot-request",
  tag: WS_METHODS.silanDecideBotRequest,
  onSuccess: ({ environmentId }, registry) =>
    Effect.sync(() => {
      bumpRosterRevision(
        environmentId,
        (atom, val) => registry.set(atom, val),
        (atom) => registry.get(atom),
      );
    }),
});

const appendBotSkillNote = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-append-bot-skill-note",
  tag: WS_METHODS.silanAppendBotSkillNote,
  onSuccess: ({ environmentId }, registry, result) =>
    Effect.sync(() => {
      bumpRosterRevision(
        environmentId,
        (atom, val) => registry.set(atom, val),
        (atom) => registry.get(atom),
      );
      bumpNoteRevision(
        environmentId,
        result.noteChange.objectId,
        (atom, val) => registry.set(atom, val),
        (atom) => registry.get(atom),
      );
    }),
});

export const silanBots = {
  rosterQueryAtom,
  skillNoteQueryAtom,
  templatesQueryAtom,
  botStreamAtom,
  createBotFromTemplate,
  mutateBot,
  mutateBotCategory,
  setProjectGovernance,
  setSpaceGovernance,
  mutateBotGroup,
  launchBotThread,
  setBotRunnerOverride,
  stopBot,
  decideBotRequest,
  appendBotSkillNote,
} as const;

const emptyOverlayAtom = Atom.make(AsyncResult.success(INITIAL_BOT_STREAM_OVERLAY));

export interface SilanBotWorkspaceView {
  readonly roster: SilanGetBotRosterResult | null;
  readonly isPending: boolean;
  readonly error: string | null;
  readonly refresh: () => void;
}

export function useSilanBotWorkspace(environmentId: EnvironmentId | null): SilanBotWorkspaceView {
  const query = useEnvironmentQuery(
    environmentId === null
      ? null
      : rosterQueryAtom({
          environmentId,
          input: { environmentId, params: { includeArchived: false } },
        }),
  );
  const streamResult = useAtomValue(
    environmentId === null
      ? emptyOverlayAtom
      : botStreamAtom({ environmentId, input: { includeBots: true } }),
  );
  const overlay = AsyncResult.getOrElse(streamResult, () => INITIAL_BOT_STREAM_OVERLAY);
  const roster = query.data === null ? null : applyBotStreamOverlayToRoster(query.data, overlay);

  return {
    roster,
    isPending: query.isPending && roster === null,
    error: query.error,
    refresh: query.refresh,
  };
}

export function useBotSkillNote(
  environmentId: EnvironmentId | null,
  objectId: SilanWorkObjectId | null,
) {
  return useEnvironmentQuery(
    environmentId === null || objectId === null
      ? null
      : skillNoteQueryAtom({
          environmentId,
          input: { objectId, limit: 32 },
        }),
  );
}

export function isBotProviderUnavailableFailure(
  result: AtomCommandResult<unknown, unknown>,
): boolean {
  if (AsyncResult.isSuccess(result)) return false;
  const failure = squashAtomCommandFailure(result);
  return (
    failure !== null &&
    typeof failure === "object" &&
    "_tag" in failure &&
    failure._tag === "SilanBotError" &&
    "reason" in failure &&
    (failure as SilanBotError).reason === "providerUnavailable"
  );
}

export function extractBotCommandErrorMessage(
  result: AtomCommandResult<unknown, unknown>,
  gt: (text: string) => string,
): string | null {
  if (AsyncResult.isSuccess(result)) return null;
  const failure = squashAtomCommandFailure(result);
  if (failure && typeof failure === "object" && "_tag" in failure) {
    if (failure._tag === "SilanBotError" && "reason" in failure) {
      const reason = (failure as SilanBotError).reason;
      switch (reason) {
        case "templateNotFound":
          return gt("The selected Bot template could not be found.");
        case "duplicateSpaceMembership":
          return gt("This Bot cannot be added to the same space more than once.");
        case "botNotActive":
          return gt("This Bot is not active right now and cannot accept new work.");
        case "botPaused":
          return gt("This Bot is paused by a hold. Resume it before assigning work.");
        case "notProjectMember":
        case "notSpaceMember":
          return gt("Add this Bot to the target space before assigning work there.");
        case "spaceNotFound":
          return gt("The selected space could not be found or has not been adopted yet.");
        case "crossSpaceForbidden":
          return gt(
            "This temporary Bot is locked to its own space. Keep it as permanent before joining another space.",
          );
        case "mountRequired":
          return gt(
            "This space has no mounted repository yet. Mount a repository first to run code tasks.",
          );
        case "ambiguousMount":
          return gt("Select which mounted repository in this space should run the task.");
        case "mountMissing":
          return gt("The mounted repository for this space could not be found on this computer.");
        case "roleForbidden":
          return gt("This Bot's role in the space does not allow that action.");
        case "delegationDepthExceeded":
          return gt("Helper delegation reached the maximum depth limit.");
        case "helperLimitExceeded":
          return gt("This Bot reached its helper limit in this space.");
        case "invalidOrgChain":
          return gt("The reporting chain would create a cycle.");
        case "providerUnavailable":
          return gt("The selected provider or model is currently unavailable.");
        case "revisionConflict":
          return gt("This record was updated elsewhere. Refresh and try again.");
        default:
          break;
      }
    }
    if (failure._tag === "SilanRevisionConflictError") {
      return gt("This record was updated elsewhere. Refresh and try again.");
    }
    if (failure._tag === "SilanAccessDeniedError") {
      return gt("Only the owner of this computer can manage Silan Bots.");
    }
  }
  if (failure instanceof Error && failure.message.trim().length > 0) {
    return failure.message;
  }
  return gt("Operation could not be completed. Please try again.");
}
