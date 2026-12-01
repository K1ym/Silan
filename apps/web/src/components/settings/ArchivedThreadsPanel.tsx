import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type { SilanBotGroup, SilanBotRosterEntry } from "@t3tools/contracts/silan/bots";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { ArchiveIcon, Trash2Icon } from "lucide-react";
import { useRef, useState } from "react";

import { useThreadActions } from "../../hooks/useThreadActions";
import { m as resolveMessage } from "~/i18n/messages";
import { useArchivedThreadSnapshots } from "../../lib/archivedThreadsState";
import { randomUUID } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { silanBots } from "../../silan/bots/botOperations";
import { SilanBotAvatar, SilanGroupAvatar } from "../../silan/bots/SilanBotAvatar";
import { SilanSpaceSeal } from "../../silan/spaces/SilanSpaceSeal";
import { silan } from "../../state/silan";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { RelativeTime } from "../RelativeTime";
import { showSilanUndoToast } from "../silan/silanUndoToast";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  type ArchivedCompanionRow,
  archivedSpaceKey,
  countVisibleArchivedItems,
  selectArchivedCompanions,
  selectSetAsideSpaces,
} from "./archivedItems.logic";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { settingsScopeEnvironmentLabels } from "./settingsScopeAxis";
import { useSearchableSetting } from "./settingsSearch";

const ARCHIVE_ACTIONS = [
  {
    action: "unarchive",
    label: msg("Restore"),
    threadLabel: msg("Restore {title}"),
    failureTitle: msg("Failed to restore thread"),
  },
  {
    action: "delete",
    label: msg("Delete", { $context: "verb, deletes a thread" }),
    threadLabel: msg("Delete {title}"),
    failureTitle: msg("Failed to delete thread"),
  },
] as const;
type ArchiveAction = (typeof ARCHIVE_ACTIONS)[number]["action"];

interface EnvironmentSpacesSnapshot {
  readonly environmentId: EnvironmentId;
  readonly entries: ReadonlyArray<SilanSpaceEntry>;
  readonly canMutate: boolean;
  readonly isLoading: boolean;
}

const archivedSpacesSnapshotAtom = Atom.family((environmentKey: string) =>
  Atom.make((get): ReadonlyArray<EnvironmentSpacesSnapshot> => {
    const environmentIds = environmentKey
      ? (JSON.parse(environmentKey) as ReadonlyArray<EnvironmentId>)
      : [];
    const results: EnvironmentSpacesSnapshot[] = [];
    for (const environmentId of environmentIds) {
      if (!get(silan.spacesCapability(environmentId))) continue;
      const result = get(silan.spacesAtom(environmentId, null));
      const canMutate = get(silan.mutateSpace.permissionAtom(environmentId));
      results.push({
        environmentId,
        entries: AsyncResult.isSuccess(result) ? result.value.entries : [],
        canMutate,
        isLoading:
          AsyncResult.isInitial(result) || (result.waiting && !AsyncResult.isSuccess(result)),
      });
    }
    return results;
  }).pipe(Atom.withLabel(`web:archived-spaces:${environmentKey}`)),
);

interface EnvironmentBotsSnapshot {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<SilanBotRosterEntry>;
  readonly groups: ReadonlyArray<SilanBotGroup>;
  readonly canMutateBot: boolean;
  readonly canMutateGroup: boolean;
  readonly isLoading: boolean;
}

const archivedBotsSnapshotAtom = Atom.family((environmentKey: string) =>
  Atom.make((get): ReadonlyArray<EnvironmentBotsSnapshot> => {
    const environmentIds = environmentKey
      ? (JSON.parse(environmentKey) as ReadonlyArray<EnvironmentId>)
      : [];
    const results: EnvironmentBotsSnapshot[] = [];
    for (const environmentId of environmentIds) {
      if (!get(silan.botsCapability(environmentId))) continue;
      const result = get(
        silanBots.rosterQueryAtom({
          environmentId,
          input: { environmentId, params: { includeArchived: true } },
        }),
      );
      const canMutateBot = get(silanBots.mutateBot.permissionAtom(environmentId));
      const canMutateGroup = get(silanBots.mutateBotGroup.permissionAtom(environmentId));
      results.push({
        environmentId,
        bots: AsyncResult.isSuccess(result) ? result.value.bots : [],
        groups: AsyncResult.isSuccess(result) ? result.value.groups : [],
        canMutateBot,
        canMutateGroup,
        isLoading:
          AsyncResult.isInitial(result) || (result.waiting && !AsyncResult.isSuccess(result)),
      });
    }
    return results;
  }).pipe(Atom.withLabel(`web:archived-bots:${environmentKey}`)),
);

export function ArchivedThreadsPanel() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const { scope, groups: projectGroups, environments } = useSettingsScope();
  const { unarchiveThread, confirmAndDeleteThread } = useThreadActions();
  const mutateSpace = useAtomCommand(silan.mutateSpace, { reportFailure: false });
  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });
  const mutateBotGroup = useAtomCommand(silanBots.mutateBotGroup, { reportFailure: false });
  const archiveThreadMutation = useOrchestrationCommand(threadEnvironment.archive, {
    reportFailure: false,
  });

  const pendingActionsRef = useRef(new Set<string>());
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [collapsedKeys, setCollapsedKeys] = useState<ReadonlySet<string>>(() => new Set());

  const {
    snapshots: archivedSnapshots,
    error: archiveError,
    isLoading: isLoadingArchive,
    refresh: refreshArchivedThreads,
  } = useArchivedThreadSnapshots(scope.environmentIds);

  const scopeEnvironmentKey = JSON.stringify(scope.environmentIds);
  const spaceSnapshots = useAtomValue(archivedSpacesSnapshotAtom(scopeEnvironmentKey));
  const botSnapshots = useAtomValue(archivedBotsSnapshotAtom(scopeEnvironmentKey));
  const isLoadingSpaces = spaceSnapshots.some((item) => item.isLoading);
  const isLoadingBots = botSnapshots.some((item) => item.isLoading);

  const environmentLabels = new Map(
    environments.map((environment) => {
      const { primary, secondary } = settingsScopeEnvironmentLabels(environment, environments);
      return [environment.environmentId, secondary ? `${primary} (${secondary})` : primary];
    }),
  );

  const canMutateSpaceByEnvironment = new Map(
    spaceSnapshots.map((item) => [item.environmentId, item.canMutate] as const),
  );
  const canMutateBotByEnvironment = new Map(
    botSnapshots.map((item) => [item.environmentId, item.canMutateBot] as const),
  );
  const canMutateGroupByEnvironment = new Map(
    botSnapshots.map((item) => [item.environmentId, item.canMutateGroup] as const),
  );

  const setAsideSpaces = selectSetAsideSpaces(
    spaceSnapshots.map((item) => ({
      environmentId: item.environmentId,
      environmentLabel: environmentLabels.get(item.environmentId) ?? item.environmentId,
      entries: item.entries,
    })),
  );
  const hasMultipleSpaceEnvironments =
    new Set(setAsideSpaces.map((item) => item.environmentId)).size > 1;

  const archivedCompanions = selectArchivedCompanions(
    botSnapshots.map((item) => ({
      environmentId: item.environmentId,
      environmentLabel: environmentLabels.get(item.environmentId) ?? item.environmentId,
      bots: item.bots,
      groups: item.groups,
    })),
  );
  const hasMultipleCompanionEnvironments =
    new Set(archivedCompanions.map((item) => item.environmentId)).size > 1;

  const { threads: archivedThreads, hasMultipleEnvironments } = (() => {
    const selectedProjectKeys =
      scope.kind === "project" || scope.kind === "checkout"
        ? new Set(scope.members.map((member) => `${member.environmentId}:${member.id}`))
        : null;
    const projectsByEnvironmentAndId = new Map(
      archivedSnapshots.flatMap(({ environmentId, snapshot }) =>
        snapshot.projects
          .filter(
            (project) =>
              selectedProjectKeys === null ||
              selectedProjectKeys.has(`${environmentId}:${project.id}`),
          )
          .map(
            (project) => [`${environmentId}:${project.id}`, { ...project, environmentId }] as const,
          ),
      ),
    );
    const logicalGroupsByProjectKey = new Map(
      projectGroups.flatMap((group) =>
        group.memberProjectRefs.map(
          (member) => [`${member.environmentId}:${member.projectId}`, group] as const,
        ),
      ),
    );
    const threads = archivedSnapshots.flatMap(({ environmentId, snapshot }) =>
      snapshot.threads
        .filter((thread) => projectsByEnvironmentAndId.has(`${environmentId}:${thread.projectId}`))
        .map((thread) => {
          const project = projectsByEnvironmentAndId.get(`${environmentId}:${thread.projectId}`)!;
          const logicalGroup = logicalGroupsByProjectKey.get(`${environmentId}:${project.id}`);
          return {
            ...presentThreadShell(environmentId, thread),
            projectTitle: logicalGroup?.displayName ?? project.title,
            environmentLabel: environmentLabels.get(environmentId) ?? environmentId,
          };
        }),
    );
    const hasMultiple = new Set(threads.map((thread) => thread.environmentId)).size > 1;
    const sortedThreads = threads.toSorted((left, right) => {
      const leftKey = left.archivedAt ?? left.createdAt;
      const rightKey = right.archivedAt ?? right.createdAt;
      return rightKey.localeCompare(leftKey) || right.id.localeCompare(left.id);
    });
    return { threads: sortedThreads, hasMultipleEnvironments: hasMultiple };
  })();

  type ArchivedThread = (typeof archivedThreads)[number];

  const [retainedSpaces, setRetainedSpaces] = useState<
    ReadonlyMap<string, (typeof setAsideSpaces)[number]>
  >(() => new Map());
  const [retainedCompanions, setRetainedCompanions] = useState<
    ReadonlyMap<string, ArchivedCompanionRow>
  >(() => new Map());
  const [retainedThreads, setRetainedThreads] = useState<ReadonlyMap<string, ArchivedThread>>(
    () => new Map(),
  );

  // Retain rows that were just restored so the 140ms collapse animation and 5s undo re-expand smoothly.
  const displayedSpaces = (() => {
    const liveKeys = new Set(setAsideSpaces.map((row) => row.key));
    const retained = [...retainedSpaces.values()].filter((row) => !liveKeys.has(row.key));
    return [...setAsideSpaces, ...retained].toSorted(
      (left, right) =>
        right.space.updatedAt.localeCompare(left.space.updatedAt) ||
        right.space.id.localeCompare(left.space.id),
    );
  })();

  const displayedCompanions = (() => {
    const liveKeys = new Set(archivedCompanions.map((row) => row.key));
    const retained = [...retainedCompanions.values()].filter((row) => !liveKeys.has(row.key));
    return [...archivedCompanions, ...retained].toSorted(
      (left, right) =>
        right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id),
    );
  })();

  const displayedThreads = (() => {
    const liveKeys = new Set(
      archivedThreads.map((thread) =>
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      ),
    );
    const retained = [...retainedThreads.entries()]
      .filter(([key]) => !liveKeys.has(key))
      .map(([, thread]) => thread);
    return [...archivedThreads, ...retained].toSorted((left, right) => {
      const leftKey = left.archivedAt ?? left.createdAt;
      const rightKey = right.archivedAt ?? right.createdAt;
      return rightKey.localeCompare(leftKey) || right.id.localeCompare(left.id);
    });
  })();

  const { visibleSpaceCount, visibleCompanionCount, visibleThreadCount, totalVisibleCount } =
    countVisibleArchivedItems({
      spaceKeys: displayedSpaces.map((row) => row.key),
      companionKeys: displayedCompanions.map((row) => row.key),
      threadKeys: displayedThreads.map((thread) =>
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      ),
      collapsedKeys,
    });

  const reportFailure = (result: AtomCommandResult<unknown, unknown> | null, title: string) => {
    if (result?._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
            : gt("An error occurred."),
      }),
    );
  };

  const setCollapsed = (key: string, collapsed: boolean) => {
    setCollapsedKeys((prev) => {
      const next = new Set(prev);
      if (collapsed) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const handleRestoreSpace = async (row: (typeof displayedSpaces)[number]) => {
    const key = archivedSpaceKey(row.environmentId, row.space.id);
    const pending = pendingActionsRef.current;
    if (pending.has(key)) return;
    pending.add(key);
    setPendingKeys(new Set(pending));
    const result = await mutateSpace({
      environmentId: row.environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change: {
          action: "reopen",
          spaceId: row.space.id,
          expectedRevision: row.space.revision,
        },
      },
    }).finally(() => {
      pending.delete(key);
      setPendingKeys(new Set(pending));
    });

    if (result._tag !== "Success") {
      reportFailure(result, gt("Failed to restore space"));
      return;
    }

    const nextRevision = result.value.space.revision;
    setRetainedSpaces((prev) => new Map(prev).set(key, row));
    setCollapsed(key, true);
    appAtomRegistry.refresh(silan.spacesAtom(row.environmentId, null));

    showSilanUndoToast({
      message: gt('Restored space "{title}"', { title: row.space.title }),
      undoErrorTitle: gt("Failed to set space aside again"),
      onUndo: async () => {
        const undoResult = await mutateSpace({
          environmentId: row.environmentId,
          input: {
            commandId: CommandId.make(randomUUID()),
            change: {
              action: "abandon",
              spaceId: row.space.id,
              expectedRevision: nextRevision,
            },
          },
        });
        if (undoResult._tag === "Failure") {
          throw squashAtomCommandFailure(undoResult) ?? new Error("Failed to set space aside");
        }
        setCollapsed(key, false);
        setRetainedSpaces((prev) => {
          const next = new Map(prev);
          next.delete(key);
          return next;
        });
        appAtomRegistry.refresh(silan.spacesAtom(row.environmentId, null));
      },
      onCommit: () => {
        setRetainedSpaces((prev) => {
          const next = new Map(prev);
          next.delete(key);
          return next;
        });
        setCollapsed(key, false);
      },
    });
  };

  const handleRestoreCompanion = async (row: ArchivedCompanionRow) => {
    const pending = pendingActionsRef.current;
    if (pending.has(row.key)) return;
    pending.add(row.key);
    setPendingKeys(new Set(pending));

    if (row.kind === "bot") {
      const result = await mutateBot({
        environmentId: row.environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          change: {
            action: "unarchive",
            botId: row.bot.id,
            expectedRevision: row.bot.revision,
          },
        },
      }).finally(() => {
        pending.delete(row.key);
        setPendingKeys(new Set(pending));
      });

      if (result._tag !== "Success") {
        reportFailure(result, gt("Failed to restore Bot"));
        return;
      }

      const nextRevision = result.value.bot.revision;
      setRetainedCompanions((prev) => new Map(prev).set(row.key, row));
      setCollapsed(row.key, true);
      appAtomRegistry.refresh(silan.botRosterAtom(row.environmentId));

      showSilanUndoToast({
        message: gt('Restored Bot "{name}"', { name: row.bot.name }),
        undoErrorTitle: gt("Failed to archive Bot again"),
        onUndo: async () => {
          const undoResult = await mutateBot({
            environmentId: row.environmentId,
            input: {
              commandId: SilanCommandId.make(randomUUID()),
              change: {
                action: "archive",
                botId: row.bot.id,
                expectedRevision: nextRevision,
              },
            },
          });
          if (undoResult._tag === "Failure") {
            throw squashAtomCommandFailure(undoResult) ?? new Error("Failed to archive Bot");
          }
          setCollapsed(row.key, false);
          setRetainedCompanions((prev) => {
            const next = new Map(prev);
            next.delete(row.key);
            return next;
          });
          appAtomRegistry.refresh(silan.botRosterAtom(row.environmentId));
        },
        onCommit: () => {
          setRetainedCompanions((prev) => {
            const next = new Map(prev);
            next.delete(row.key);
            return next;
          });
          setCollapsed(row.key, false);
        },
      });
      return;
    }

    const result = await mutateBotGroup({
      environmentId: row.environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "unarchive",
          groupId: row.group.id,
          expectedRevision: row.group.revision,
        },
      },
    }).finally(() => {
      pending.delete(row.key);
      setPendingKeys(new Set(pending));
    });

    if (result._tag !== "Success") {
      reportFailure(result, gt("Failed to restore Group"));
      return;
    }

    const nextRevision = result.value.group.revision;
    setRetainedCompanions((prev) => new Map(prev).set(row.key, row));
    setCollapsed(row.key, true);
    appAtomRegistry.refresh(silan.botRosterAtom(row.environmentId));

    showSilanUndoToast({
      message: gt('Restored Group "{title}"', { title: row.group.title }),
      undoErrorTitle: gt("Failed to archive Group again"),
      onUndo: async () => {
        const undoResult = await mutateBotGroup({
          environmentId: row.environmentId,
          input: {
            commandId: SilanCommandId.make(randomUUID()),
            change: {
              action: "archive",
              groupId: row.group.id,
              expectedRevision: nextRevision,
            },
          },
        });
        if (undoResult._tag === "Failure") {
          throw squashAtomCommandFailure(undoResult) ?? new Error("Failed to archive Group");
        }
        setCollapsed(row.key, false);
        setRetainedCompanions((prev) => {
          const next = new Map(prev);
          next.delete(row.key);
          return next;
        });
        appAtomRegistry.refresh(silan.botRosterAtom(row.environmentId));
      },
      onCommit: () => {
        setRetainedCompanions((prev) => {
          const next = new Map(prev);
          next.delete(row.key);
          return next;
        });
        setCollapsed(row.key, false);
      },
    });
  };

  const handleThreadAction = async (action: ArchiveAction, thread: ArchivedThread) => {
    const target = scopeThreadRef(thread.environmentId, thread.id);
    const key = scopedThreadKey(target);
    // Context menus can outlive their render, so checks and cleanup use the live set.
    const pending = pendingActionsRef.current;
    if (pending.has(key)) return;
    pending.add(key);
    setPendingKeys(new Set(pending));
    const result = await settlePromise(async () => {
      const outcome = await (action === "unarchive"
        ? unarchiveThread(target)
        : confirmAndDeleteThread(target, thread.title));
      if (outcome._tag === "Success") refreshArchivedThreads();
      return outcome;
    }).finally(() => {
      pending.delete(key);
      setPendingKeys(new Set(pending));
    });
    const commandResult = result._tag === "Failure" ? result : result.value;
    if (commandResult?._tag !== "Success") {
      reportFailure(
        commandResult,
        m(ARCHIVE_ACTIONS.find((entry) => entry.action === action)!.failureTitle),
      );
      return;
    }

    if (action === "unarchive") {
      setRetainedThreads((prev) => new Map(prev).set(key, thread));
      setCollapsed(key, true);
      showSilanUndoToast({
        message: gt('Restored thread "{title}"', { title: thread.title }),
        undoErrorTitle: gt("Failed to archive thread again"),
        onUndo: async () => {
          const undoResult = await archiveThreadMutation({
            environmentId: target.environmentId,
            input: { threadId: target.threadId },
          });
          if (undoResult._tag === "Failure") {
            throw squashAtomCommandFailure(undoResult) ?? new Error("Failed to archive thread");
          }
          setCollapsed(key, false);
          setRetainedThreads((prev) => {
            const next = new Map(prev);
            next.delete(key);
            return next;
          });
          refreshArchivedThreads();
        },
        onCommit: () => {
          setRetainedThreads((prev) => {
            const next = new Map(prev);
            next.delete(key);
            return next;
          });
          setCollapsed(key, false);
        },
      });
    }
  };

  const handleContextMenu = async (thread: ArchivedThread, position: { x: number; y: number }) => {
    const pending = pendingActionsRef.current;
    if (pending.has(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)))) return;
    const result = await settlePromise(async () => {
      const clicked = await readLocalApi()?.contextMenu.show(
        ARCHIVE_ACTIONS.map(({ action, label }) => ({
          id: action,
          label: m(label),
          destructive: action === "delete",
        })),
        position,
      );
      if (clicked === "unarchive" || clicked === "delete") {
        await handleThreadAction(clicked, thread);
      }
    });
    reportFailure(result, gt("Archived thread action failed"));
  };

  const isLoadingAll =
    (isLoadingArchive || isLoadingSpaces || isLoadingBots) && totalVisibleCount === 0;
  const hasSpacesSection =
    displayedSpaces.length > 0 && (visibleSpaceCount > 0 || retainedSpaces.size > 0);
  const hasCompanionsSection =
    displayedCompanions.length > 0 && (visibleCompanionCount > 0 || retainedCompanions.size > 0);
  const hasThreadsSection =
    displayedThreads.length > 0 && (visibleThreadCount > 0 || retainedThreads.size > 0);
  const archiveSetting = searchableSetting("archive");

  const restorableCountLabel =
    totalVisibleCount > 0 ? (
      <span className="text-xs text-muted-foreground tabular-nums">
        {gt("{count, plural, one {# item restorable} other {# items restorable}}", {
          count: totalVisibleCount,
        })}
      </span>
    ) : null;

  return (
    <SettingsPageContainer>
      {!hasSpacesSection && !hasCompanionsSection && !hasThreadsSection ? (
        <SettingsSection
          id={isLoadingAll ? undefined : archiveSetting.id}
          title={gt("Archived & set aside")}
        >
          <SettingsRow
            title={
              <span className="inline-flex items-center gap-2">
                {isLoadingAll ? (
                  <Spinner size="sm" tone="muted" />
                ) : (
                  <ArchiveIcon className="size-3.5 text-muted-foreground" />
                )}
                {isLoadingAll
                  ? gt("Loading archived items")
                  : archiveError
                    ? gt("Could not load archived items")
                    : gt("No archived or set-aside items")}
              </span>
            }
            description={
              isLoadingAll
                ? gt("Checking connected environments.")
                : (archiveError ??
                  gt(
                    "Set-aside spaces, archived Bots and Groups, and legacy coding threads will appear here.",
                  ))
            }
          />
        </SettingsSection>
      ) : (
        <>
          {hasSpacesSection ? (
            <SettingsSection
              id={archiveSetting.id}
              title={gt("Set-aside spaces")}
              headerAction={restorableCountLabel}
            >
              {displayedSpaces.map((row) => {
                const canMutate = canMutateSpaceByEnvironment.get(row.environmentId) ?? false;
                const isCollapsed = collapsedKeys.has(row.key);
                const mountCount = row.space.mounts.length;
                return (
                  <div
                    key={row.key}
                    className="silan-collapse-row"
                    data-collapsed={isCollapsed ? "true" : undefined}
                  >
                    <div>
                      <SettingsRow
                        title={
                          <span className="inline-flex min-w-0 items-center gap-2.5">
                            <SilanSpaceSeal space={row.space} size="sm" />
                            <span className="truncate">{row.space.title}</span>
                          </span>
                        }
                        description={
                          <span
                            className={hasMultipleSpaceEnvironments ? "block truncate" : undefined}
                          >
                            {hasMultipleSpaceEnvironments ? `${row.environmentLabel} · ` : null}
                            <T>
                              Set aside{" "}
                              <Var>
                                <RelativeTime timestamp={row.space.updatedAt} />
                              </Var>
                            </T>
                            {mountCount > 0 ? (
                              <>
                                {" · "}
                                {gt("{count, plural, one {# mount} other {# mounts}}", {
                                  count: mountCount,
                                })}
                              </>
                            ) : null}
                          </span>
                        }
                        control={
                          <Button
                            type="button"
                            variant="primary-text"
                            size="sm"
                            disabled={!canMutate || pendingKeys.has(row.key) || isCollapsed}
                            aria-label={gt("Restore {title}", { title: row.space.title })}
                            onClick={() => void handleRestoreSpace(row)}
                          >
                            {gt("Restore")}
                          </Button>
                        }
                      />
                    </div>
                  </div>
                );
              })}
            </SettingsSection>
          ) : null}

          {hasCompanionsSection ? (
            <SettingsSection
              id={!hasSpacesSection ? archiveSetting.id : undefined}
              title={gt("Archived Bots & Groups")}
              headerAction={!hasSpacesSection ? restorableCountLabel : undefined}
            >
              {displayedCompanions.map((row) => {
                const isCollapsed = collapsedKeys.has(row.key);
                const canMutate =
                  row.kind === "bot"
                    ? (canMutateBotByEnvironment.get(row.environmentId) ?? false)
                    : (canMutateGroupByEnvironment.get(row.environmentId) ?? false);
                const label = row.kind === "bot" ? row.bot.name : row.group.title;
                const memberCount =
                  row.kind === "group"
                    ? row.group.members.length + (row.group.lead.kind === "silan" ? 1 : 0)
                    : 0;
                return (
                  <div
                    key={row.key}
                    className="silan-collapse-row"
                    data-collapsed={isCollapsed ? "true" : undefined}
                  >
                    <div>
                      <SettingsRow
                        title={
                          <span className="inline-flex min-w-0 items-center gap-2.5">
                            {row.kind === "bot" ? (
                              <SilanBotAvatar seed={row.bot.avatar.seed} size={24} alt={label} />
                            ) : (
                              <SilanGroupAvatar
                                lead={row.group.lead}
                                members={row.group.members}
                                botsById={row.botsById}
                                size={24}
                              />
                            )}
                            <span className="truncate">{label}</span>
                          </span>
                        }
                        description={
                          <span
                            className={
                              hasMultipleCompanionEnvironments ? "block truncate" : undefined
                            }
                          >
                            {hasMultipleCompanionEnvironments ? `${row.environmentLabel} · ` : null}
                            {row.kind === "bot" ? (
                              <>
                                {row.bot.tenancy === "permanent"
                                  ? gt("Permanent Bot")
                                  : gt("Temporary Bot")}
                                {" · "}
                                <T>
                                  Archived{" "}
                                  <Var>
                                    <RelativeTime timestamp={row.bot.updatedAt} />
                                  </Var>
                                </T>
                              </>
                            ) : (
                              <>
                                {gt("Group")}
                                {" · "}
                                {gt("{count, plural, one {# member} other {# members}}", {
                                  count: memberCount,
                                })}
                                {" · "}
                                <T>
                                  Archived{" "}
                                  <Var>
                                    <RelativeTime timestamp={row.group.updatedAt} />
                                  </Var>
                                </T>
                              </>
                            )}
                          </span>
                        }
                        control={
                          <Button
                            type="button"
                            variant="primary-text"
                            size="sm"
                            disabled={!canMutate || pendingKeys.has(row.key) || isCollapsed}
                            aria-label={gt("Restore {title}", { title: label })}
                            onClick={() => void handleRestoreCompanion(row)}
                          >
                            {gt("Restore")}
                          </Button>
                        }
                      />
                    </div>
                  </div>
                );
              })}
            </SettingsSection>
          ) : null}

          {hasThreadsSection ? (
            <SettingsSection
              id={!hasSpacesSection && !hasCompanionsSection ? archiveSetting.id : undefined}
              title={gt("Legacy coding threads")}
              headerAction={
                !hasSpacesSection && !hasCompanionsSection ? restorableCountLabel : undefined
              }
            >
              {displayedThreads.map((thread) => {
                const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
                const isCollapsed = collapsedKeys.has(threadKey);
                const isPending = pendingKeys.has(threadKey) || isCollapsed;
                return (
                  <div
                    key={threadKey}
                    className="silan-collapse-row"
                    data-collapsed={isCollapsed ? "true" : undefined}
                  >
                    <div>
                      <SettingsRow
                        onContextMenu={(event) => {
                          event.preventDefault();
                          void handleContextMenu(thread, { x: event.clientX, y: event.clientY });
                        }}
                        title={thread.title}
                        description={
                          <span className={hasMultipleEnvironments ? "block truncate" : undefined}>
                            {hasMultipleEnvironments ? `${thread.environmentLabel} · ` : null}
                            {thread.projectTitle}
                            {" · "}
                            <T>
                              Archived{" "}
                              <Var>
                                <RelativeTime timestamp={thread.archivedAt ?? thread.createdAt} />
                              </Var>
                            </T>
                          </span>
                        }
                        control={
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Button
                              type="button"
                              variant="primary-text"
                              size="sm"
                              aria-label={gt("Restore {title}", { title: thread.title })}
                              disabled={isPending}
                              onClick={() => void handleThreadAction("unarchive", thread)}
                            >
                              {gt("Restore")}
                            </Button>
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <Button
                                    type="button"
                                    variant="ghost-destructive"
                                    size="icon-sm"
                                    aria-label={gt("Delete {title}", { title: thread.title })}
                                    disabled={isPending}
                                    onClick={() => void handleThreadAction("delete", thread)}
                                  />
                                }
                              >
                                <Trash2Icon className="size-3.5" />
                              </TooltipTrigger>
                              <TooltipPopup>
                                {gt("Delete", { $context: "verb, deletes a thread" })}
                              </TooltipPopup>
                            </Tooltip>
                          </div>
                        }
                      />
                    </div>
                  </div>
                );
              })}
            </SettingsSection>
          ) : null}

          {totalVisibleCount === 0 &&
          (retainedSpaces.size > 0 || retainedCompanions.size > 0 || retainedThreads.size > 0) ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              {gt("No archived or set-aside items.")}
            </p>
          ) : null}
        </>
      )}
    </SettingsPageContainer>
  );
}
