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
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg, T, useGT, useMessages } from "gt-react";
import { ArchiveIcon, Trash2Icon } from "lucide-react";
import { useRef, useState } from "react";

import { useThreadActions } from "../../hooks/useThreadActions";
import { m as resolveMessage } from "~/i18n/messages";
import { useArchivedThreadSnapshots } from "../../lib/archivedThreadsState";
import { randomUUID } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { appAtomRegistry } from "../../rpc/atomRegistry";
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
  archivedSpaceKey,
  countVisibleArchivedItems,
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

export function ArchivedThreadsPanel() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const { scope, groups: projectGroups, environments } = useSettingsScope();
  const { unarchiveThread, confirmAndDeleteThread } = useThreadActions();
  const mutateSpace = useAtomCommand(silan.mutateSpace, { reportFailure: false });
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

  const spaceEnvironmentKey = JSON.stringify(scope.environmentIds);
  const spaceSnapshots = useAtomValue(archivedSpacesSnapshotAtom(spaceEnvironmentKey));
  const isLoadingSpaces = spaceSnapshots.some((item) => item.isLoading);

  const environmentLabels = new Map(
    environments.map((environment) => {
      const { primary, secondary } = settingsScopeEnvironmentLabels(environment, environments);
      return [environment.environmentId, secondary ? `${primary} (${secondary})` : primary];
    }),
  );

  const canMutateSpaceByEnvironment = new Map(
    spaceSnapshots.map((item) => [item.environmentId, item.canMutate] as const),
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

  const { visibleSpaceCount, visibleThreadCount, totalVisibleCount } = countVisibleArchivedItems({
    spaceKeys: displayedSpaces.map((row) => row.key),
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

  const isLoadingAll = (isLoadingArchive || isLoadingSpaces) && totalVisibleCount === 0;
  const hasSpacesSection =
    displayedSpaces.length > 0 && (visibleSpaceCount > 0 || retainedSpaces.size > 0);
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
      {!hasSpacesSection && !hasThreadsSection ? (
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
                  gt("Set-aside spaces and archived legacy coding threads will appear here."))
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
                              Set aside <RelativeTime timestamp={row.space.updatedAt} />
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

          {hasThreadsSection ? (
            <SettingsSection
              id={!hasSpacesSection ? archiveSetting.id : undefined}
              title={gt("Legacy coding threads")}
              headerAction={!hasSpacesSection ? restorableCountLabel : undefined}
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
                              <RelativeTime timestamp={thread.archivedAt ?? thread.createdAt} />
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

          {totalVisibleCount === 0 && (retainedSpaces.size > 0 || retainedThreads.size > 0) ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              {gt("No archived or set-aside items.")}
            </p>
          ) : null}
        </>
      )}
    </SettingsPageContainer>
  );
}
