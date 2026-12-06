import { useAtomValue } from "@effect/atom-react";
import type { SilanBotGroupId } from "@t3tools/contracts/silan/bots";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { BotIcon, ChevronRightIcon, PlusIcon, UsersIcon } from "lucide-react";
import { useRef, useState } from "react";

import {
  type ArchivedCompanionRow,
  selectArchivedCompanions,
  summarizeQuietArchivedCompanions,
} from "../../components/settings/archivedItems.logic";
import { showSilanUndoToast } from "../../components/silan/silanUndoToast";
import { Button } from "../../components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { ScrollArea } from "../../components/ui/scroll-area";
import { SidebarInset } from "../../components/ui/sidebar";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { cn, randomUUID } from "../../lib/utils";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useEnvironmentQuery } from "../../state/query";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { silanEnvironmentSearch } from "../shell/silanSearch";
import { silanEnvironmentSelectionAtom } from "../shell/silanShellState";
import { useSilanSpaces } from "../spaces/silanSpacesQuery";
import { getSilanEmptyPlateSvg } from "./botAssets";
import { extractBotCommandErrorMessage, silanBots, useSilanBotWorkspace } from "./botOperations";
import {
  deriveBotAvatarRingState,
  resolveBotJoinedSpaces,
  shouldGoBackOnBotsFlowCancel,
  shouldOpenCreateBotDialog,
  type BotsIndexSearch,
} from "./botState.logic";
import {
  BotProposalCard,
  formatBotActivityShort,
  KeepTemporaryBotDialog,
} from "./BotProposalAndKeepDialogs";
import { CreateBotDialog } from "./CreateBotDialog";
import { SilanBotAvatar, SilanGroupAvatar } from "./SilanBotAvatar";
import { CreateGroupDialog } from "./SilanGroupPage";

export {
  formatBotActivityShort,
  formatBotRoleLabel,
  formatBotShortRoleBadge,
  formatBotSourceBadge,
  KeepTemporaryBotDialog,
} from "./BotProposalAndKeepDialogs";
export { CreateBotDialog } from "./CreateBotDialog";

const emptyProviders = Atom.make<ReadonlyArray<never>>([]);
const noPermissionAtom = Atom.make(false);

export function SilanBotsLandingPage({ search }: { readonly search: BotsIndexSearch }) {
  const gt = useGT();
  const navigate = useNavigate();
  const router = useRouter();
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const environmentId = selection.status === "select-environment" ? null : selection.environmentId;
  const workspace = useSilanBotWorkspace(environmentId);
  const archivedRosterQuery = useEnvironmentQuery(
    environmentId === null
      ? null
      : silanBots.rosterQueryAtom({
          environmentId,
          input: { environmentId, params: { includeArchived: true } },
        }),
  );
  const canMutateBot = useAtomValue(
    environmentId === null ? noPermissionAtom : silanBots.mutateBot.permissionAtom(environmentId),
  );
  const canMutateGroup = useAtomValue(
    environmentId === null
      ? noPermissionAtom
      : silanBots.mutateBotGroup.permissionAtom(environmentId),
  );
  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });
  const mutateBotGroup = useAtomCommand(silanBots.mutateBotGroup, { reportFailure: false });
  const spacesQuery = useSilanSpaces(environmentId);
  const spaces = spacesQuery.spaces;
  const rawProviders = useAtomValue(
    environmentId === null ? emptyProviders : providersIgnoringCheckedAtAtom(environmentId),
  );
  const providerEntries = deriveProviderInstanceEntries(rawProviders);

  const [mountedWithFlow] = useState<boolean>(() =>
    Boolean(search.flow || search.proposalBotId || search.keepBotId),
  );
  const dismissedByCompletionRef = useRef(false);
  const [archivedExpanded, setArchivedExpanded] = useState(false);
  const pendingRestoreKeysRef = useRef(new Set<string>());
  const [pendingRestoreKeys, setPendingRestoreKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [collapsedRestoreKeys, setCollapsedRestoreKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [retainedArchivedCompanions, setRetainedArchivedCompanions] = useState<
    ReadonlyMap<string, ArchivedCompanionRow>
  >(() => new Map());

  const clearFlowSearch = () => {
    void navigate({
      to: "/bots",
      search: silanEnvironmentSearch(search.environmentId),
      replace: true,
    });
  };

  const handleDismissFlowDialog = () => {
    const completed = dismissedByCompletionRef.current;
    dismissedByCompletionRef.current = false;
    if (completed) return;
    if (
      shouldGoBackOnBotsFlowCancel({
        mountedWithFlow,
        canGoBack: router.history.canGoBack(),
        dismissedByCompletion: false,
      })
    ) {
      router.history.back();
      return;
    }
    clearFlowSearch();
  };

  if (selection.status === "select-environment" || environmentId === null) {
    return (
      <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        <WorkspacePageHeader electron={isElectron}>
          <h1 data-silan-display="" className="text-sm font-medium">
            {gt("Bots")}
          </h1>
        </WorkspacePageHeader>
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>
              {selection.status === "select-environment"
                ? gt("Choose a connected computer for Silan.")
                : selection.status === "loading"
                  ? gt("Connecting to Silan…")
                  : gt("No computer connected", { $context: "silan unconnected capsule" })}
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      </SidebarInset>
    );
  }

  const roster = workspace.roster;
  const bots = roster?.bots ?? [];
  const categories = roster?.categories ?? [];
  const groups = (roster?.groups ?? []).filter((group) => group.lifecycle === "active");
  const proposedBots = bots.filter((bot) => bot.lifecycle === "proposed");
  const permanentBots = bots.filter(
    (bot) =>
      (bot.lifecycle === "active" || bot.lifecycle === "paused") && bot.tenancy === "permanent",
  );
  const temporaryBots = bots.filter(
    (bot) =>
      (bot.lifecycle === "active" || bot.lifecycle === "paused") && bot.tenancy === "temporary",
  );
  const botsById = new Map(bots.map((bot) => [bot.id, bot] as const));

  const customizingProposal = search.proposalBotId
    ? (bots.find((bot) => bot.id === search.proposalBotId && bot.lifecycle === "proposed") ?? null)
    : null;
  const keepingBot = search.keepBotId
    ? (bots.find((bot) => bot.id === search.keepBotId && bot.tenancy === "temporary") ?? null)
    : null;

  const isEmptyDirectory =
    !workspace.isPending &&
    proposedBots.length === 0 &&
    permanentBots.length === 0 &&
    temporaryBots.length === 0 &&
    groups.length === 0;

  const archivedRoster = archivedRosterQuery.data ?? roster;
  const liveArchivedCompanions = selectArchivedCompanions(
    archivedRoster
      ? [
          {
            environmentId,
            environmentLabel: "",
            bots: archivedRoster.bots,
            groups: archivedRoster.groups,
          },
        ]
      : [],
  );
  const displayedArchivedCompanions = (() => {
    const liveKeys = new Set(liveArchivedCompanions.map((row) => row.key));
    const retained = [...retainedArchivedCompanions.values()].filter(
      (row) => !liveKeys.has(row.key),
    );
    return [...liveArchivedCompanions, ...retained].toSorted(
      (left, right) =>
        right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id),
    );
  })();
  const archivedSummary = summarizeQuietArchivedCompanions({
    rows: displayedArchivedCompanions,
    collapsedKeys: collapsedRestoreKeys,
    retainedCount: retainedArchivedCompanions.size,
  });

  const setRestoreCollapsed = (key: string, collapsed: boolean) => {
    setCollapsedRestoreKeys((prev) => {
      const next = new Set(prev);
      if (collapsed) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const handleRestoreArchivedCompanion = async (row: ArchivedCompanionRow) => {
    const pending = pendingRestoreKeysRef.current;
    if (pending.has(row.key)) return;
    pending.add(row.key);
    setPendingRestoreKeys(new Set(pending));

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
        setPendingRestoreKeys(new Set(pending));
      });

      const err = extractBotCommandErrorMessage(result, gt);
      if (err !== null || result._tag !== "Success") {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Failed to restore Bot"),
            description: err ?? gt("Operation could not be completed. Please try again."),
          }),
        );
        return;
      }

      const nextRevision = result.value.bot.revision;
      setRetainedArchivedCompanions((prev) => new Map(prev).set(row.key, row));
      setRestoreCollapsed(row.key, true);
      archivedRosterQuery.refresh();
      workspace.refresh();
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
          const undoErr = extractBotCommandErrorMessage(undoResult, gt);
          if (undoErr !== null) {
            throw new Error(undoErr);
          }
          setRestoreCollapsed(row.key, false);
          setRetainedArchivedCompanions((prev) => {
            const next = new Map(prev);
            next.delete(row.key);
            return next;
          });
          archivedRosterQuery.refresh();
          workspace.refresh();
          appAtomRegistry.refresh(silan.botRosterAtom(row.environmentId));
        },
        onCommit: () => {
          setRetainedArchivedCompanions((prev) => {
            const next = new Map(prev);
            next.delete(row.key);
            return next;
          });
          setRestoreCollapsed(row.key, false);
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
      setPendingRestoreKeys(new Set(pending));
    });

    const err = extractBotCommandErrorMessage(result, gt);
    if (err !== null || result._tag !== "Success") {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Failed to restore Group"),
          description: err ?? gt("Operation could not be completed. Please try again."),
        }),
      );
      return;
    }

    const nextRevision = result.value.group.revision;
    setRetainedArchivedCompanions((prev) => new Map(prev).set(row.key, row));
    setRestoreCollapsed(row.key, true);
    archivedRosterQuery.refresh();
    workspace.refresh();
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
        const undoErr = extractBotCommandErrorMessage(undoResult, gt);
        if (undoErr !== null) {
          throw new Error(undoErr);
        }
        setRestoreCollapsed(row.key, false);
        setRetainedArchivedCompanions((prev) => {
          const next = new Map(prev);
          next.delete(row.key);
          return next;
        });
        archivedRosterQuery.refresh();
        workspace.refresh();
        appAtomRegistry.refresh(silan.botRosterAtom(row.environmentId));
      },
      onCommit: () => {
        setRetainedArchivedCompanions((prev) => {
          const next = new Map(prev);
          next.delete(row.key);
          return next;
        });
        setRestoreCollapsed(row.key, false);
      },
    });
  };

  const temporaryBotLabel = gt("Temporary", { $context: "silan bot tenancy" });
  const archivedTriggerLabel =
    archivedSummary.visibleBotCount > 0 && archivedSummary.visibleGroupCount > 0
      ? gt(
          "Archived · {bots, plural, one {# Bot} other {# Bots}}, {groups, plural, one {# Group} other {# Groups}}",
          { bots: archivedSummary.visibleBotCount, groups: archivedSummary.visibleGroupCount },
        )
      : archivedSummary.visibleBotCount > 0
        ? gt("Archived · {count, plural, one {# Bot} other {# Bots}}", {
            count: archivedSummary.visibleBotCount,
          })
        : archivedSummary.visibleGroupCount > 0
          ? gt("Archived · {count, plural, one {# Group} other {# Groups}}", {
              count: archivedSummary.visibleGroupCount,
            })
          : gt("Archived");
  const noBotsSvg = getSilanEmptyPlateSvg("no-bots");
  return (
    <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={isElectron}>
        <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
          <h1 data-silan-display="" className="truncate text-sm font-medium">
            {gt("Bots & Groups")}
          </h1>
          {!isEmptyDirectory ? (
            <div className="flex shrink-0 items-center gap-2">
              <Button
                size="xs"
                variant="outline"
                onClick={() =>
                  void navigate({
                    to: "/bots",
                    search: { environmentId, flow: "group" },
                  })
                }
              >
                <UsersIcon className="size-3.5" aria-hidden="true" />
                {gt("New group")}
              </Button>
              <Button
                size="xs"
                variant="default"
                onClick={() =>
                  void navigate({
                    to: "/bots",
                    search: { environmentId, flow: "create" },
                  })
                }
              >
                <PlusIcon className="size-3.5" aria-hidden="true" />
                {gt("Create a Bot")}
              </Button>
            </div>
          ) : null}
        </div>
      </WorkspacePageHeader>

      <ScrollArea className="min-h-0 flex-1">
        <div className="relative mx-auto flex max-w-195 flex-col gap-7 px-6 py-8">
          {workspace.isPending ? (
            <p className="text-sm text-muted-foreground" role="status">
              {gt("Loading Bot roster…")}
            </p>
          ) : workspace.error && roster === null ? (
            <div className="flex items-center gap-3 rounded-xl border border-border p-4 text-sm">
              <span className="text-muted-foreground">{workspace.error}</span>
              <Button size="xs" variant="outline" onClick={workspace.refresh}>
                {gt("Retry")}
              </Button>
            </div>
          ) : isEmptyDirectory ? (
            <div
              className="flex flex-col items-center justify-center gap-4 py-14 text-center"
              data-testid="bots-empty-state"
            >
              {noBotsSvg ? (
                <div
                  data-silan-empty-plate=""
                  aria-hidden="true"
                  dangerouslySetInnerHTML={{ __html: noBotsSvg }}
                />
              ) : null}
              <div className="max-w-md space-y-1.5">
                <h2 data-silan-display="" className="text-lg font-medium text-foreground">
                  {gt("No Bots yet")}
                </h2>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                <Button
                  variant="default"
                  onClick={() =>
                    void navigate({
                      to: "/bots",
                      search: { environmentId, flow: "create" },
                    })
                  }
                >
                  <PlusIcon className="size-4" aria-hidden="true" />
                  {gt("Create a Bot")}
                </Button>
                <Button
                  variant="outline"
                  onClick={() =>
                    void navigate({
                      to: "/bots",
                      search: { environmentId, flow: "draft" },
                    })
                  }
                >
                  <BotIcon className="size-4" aria-hidden="true" />
                  {gt("Draft a Bot")}
                </Button>
              </div>
            </div>
          ) : (
            <>
              {proposedBots.length > 0 ? (
                <section className="flex flex-col gap-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-xs font-medium text-muted-foreground">
                      {gt("Draft proposals · {count}", { count: proposedBots.length })}
                    </h2>
                  </div>
                  <div className="flex flex-col gap-3">
                    {proposedBots.map((bot) => (
                      <BotProposalCard
                        key={bot.id}
                        environmentId={environmentId}
                        bot={bot}
                        providerEntries={providerEntries}
                        spaces={spaces}
                        onCustomize={(target) =>
                          void navigate({
                            to: "/bots",
                            search: { environmentId, flow: "create", proposalBotId: target.id },
                          })
                        }
                        onAccepted={(botId) =>
                          void navigate({
                            to: "/bots/$botId",
                            params: { botId },
                            search: { environmentId },
                          })
                        }
                      />
                    ))}
                  </div>
                </section>
              ) : null}

              {permanentBots.length > 0 ? (
                <section className="flex flex-col gap-3">
                  <h2 className="text-xs font-medium text-muted-foreground">
                    {gt("Permanent Bots · {count}", { count: permanentBots.length })}
                  </h2>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {permanentBots.map((bot) => {
                      const catName = categories.find((c) => c.id === bot.categoryId)?.name;
                      const joined = resolveBotJoinedSpaces(bot, spaces);
                      return (
                        <Link
                          key={bot.id}
                          to="/bots/$botId"
                          params={{ botId: bot.id }}
                          search={{ environmentId }}
                          className="flex items-start gap-3 rounded-xl border border-border bg-card p-3.5 transition-colors hover:bg-secondary/40"
                        >
                          <SilanBotAvatar
                            seed={bot.avatar.seed}
                            state={deriveBotAvatarRingState(bot)}
                            size={42}
                            alt={bot.name}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span
                                data-silan-display=""
                                className="truncate text-sm font-medium text-foreground"
                              >
                                {bot.name}
                              </span>
                              {catName ? (
                                <span className="rounded bg-secondary px-1.5 py-0.5 text-2xs text-muted-foreground">
                                  {catName}
                                </span>
                              ) : null}
                            </div>
                            <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                              {bot.summary}
                            </p>
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-foreground/80">
                              <span>{formatBotActivityShort(bot, gt)}</span>
                              {joined.length > 0 ? (
                                <>
                                  <span className="text-muted-foreground">·</span>
                                  <span className="text-muted-foreground">
                                    {gt("{count} spaces", { count: joined.length })}
                                  </span>
                                </>
                              ) : null}
                            </div>
                          </div>
                        </Link>
                      );
                    })}
                  </div>
                </section>
              ) : null}

              {temporaryBots.length > 0 ? (
                <section className="flex flex-col gap-3">
                  <h2 className="text-xs font-medium text-muted-foreground">
                    {gt("Temporary · {count}", {
                      count: temporaryBots.length,
                      $context: "silan temporary bots heading",
                    })}
                  </h2>
                  <div className="flex flex-col gap-2">
                    {temporaryBots.map((bot) => {
                      const boundSpaceTitle = bot.spaceId
                        ? (spacesQuery.spacesById.get(bot.spaceId)?.title ?? null)
                        : null;
                      return (
                        <div
                          key={bot.id}
                          className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card p-3.5"
                        >
                          <Link
                            to="/bots/$botId"
                            params={{ botId: bot.id }}
                            search={{ environmentId }}
                            className="flex min-w-0 flex-1 items-center gap-3"
                          >
                            <SilanBotAvatar
                              seed={bot.avatar.seed}
                              state={deriveBotAvatarRingState(bot)}
                              size={38}
                              alt={bot.name}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span
                                  data-silan-display=""
                                  className="truncate text-sm font-medium text-foreground"
                                >
                                  {bot.name}
                                </span>
                                <span className="rounded bg-secondary px-1.5 py-0.5 text-2xs text-muted-foreground">
                                  {boundSpaceTitle
                                    ? `${temporaryBotLabel} · ${boundSpaceTitle}`
                                    : temporaryBotLabel}
                                </span>
                              </div>
                              <p className="truncate text-xs text-muted-foreground">
                                {bot.summary}
                              </p>
                            </div>
                          </Link>
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() =>
                              void navigate({
                                to: "/bots",
                                search: { environmentId, keepBotId: bot.id },
                              })
                            }
                          >
                            {gt("Keep…", { $context: "silan keep bot button" })}
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ) : null}

              {groups.length > 0 ? (
                <section className="flex flex-col gap-3">
                  <h2 className="text-xs font-medium text-muted-foreground">
                    {gt("Active Groups · {count}", { count: groups.length })}
                  </h2>
                  <div className="flex flex-col gap-2">
                    {groups.map((group) => {
                      const leadLabel =
                        group.lead.kind === "silan"
                          ? gt("Silan")
                          : (botsById.get(group.lead.botId)?.name ?? gt("Bot"));
                      const spaceTitle = group.spaceId
                        ? (spacesQuery.spacesById.get(group.spaceId)?.title ?? null)
                        : null;
                      return (
                        <Link
                          key={group.id}
                          to="/groups/$groupId"
                          params={{ groupId: group.id }}
                          search={{ environmentId }}
                          className="flex items-center gap-3 rounded-xl border border-border bg-card p-3.5 transition-colors hover:bg-secondary/40"
                        >
                          <SilanGroupAvatar
                            lead={group.lead}
                            members={group.members}
                            botsById={botsById}
                            size={38}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span
                                data-silan-display=""
                                className="truncate text-sm font-medium text-foreground"
                              >
                                {group.title}
                              </span>
                              <span data-silan-mono="" className="text-xs text-muted-foreground">
                                {gt("{lead} leads · {count} members", {
                                  lead: leadLabel,
                                  count:
                                    group.members.length + (group.lead.kind === "silan" ? 1 : 0),
                                })}
                              </span>
                              {spaceTitle ? (
                                <span className="rounded bg-secondary px-1.5 py-0.5 text-2xs text-muted-foreground">
                                  {spaceTitle}
                                </span>
                              ) : null}
                            </div>
                            {group.goal ? (
                              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                                {group.goal}
                              </p>
                            ) : null}
                          </div>
                        </Link>
                      );
                    })}
                  </div>
                </section>
              ) : null}
            </>
          )}

          {!workspace.isPending && archivedSummary.showRow ? (
            <section
              aria-label={gt("Archived Bots & Groups")}
              data-silan-archived-companions=""
              className="flex flex-col gap-1 pt-2"
            >
              <button
                type="button"
                aria-expanded={archivedExpanded}
                onClick={() => setArchivedExpanded((prev) => !prev)}
                className="flex h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 text-xs text-muted-foreground transition-colors hover:bg-silan-row hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <ChevronRightIcon
                    aria-hidden="true"
                    strokeWidth={1.5}
                    className={cn(
                      "size-3.5 shrink-0 transition-transform",
                      archivedExpanded && "rotate-90",
                    )}
                  />
                  <span className="truncate tabular-nums">{archivedTriggerLabel}</span>
                </span>
                <span className="shrink-0 text-muted-foreground">
                  {archivedExpanded
                    ? gt("Collapse", { $context: "silan archived disclosure" })
                    : gt("Expand", { $context: "silan archived disclosure" })}
                </span>
              </button>

              <div
                className="silan-collapse-row"
                data-collapsed={!archivedExpanded ? "true" : undefined}
              >
                <div inert={!archivedExpanded} className="flex flex-col ps-3 pt-0.5">
                  {displayedArchivedCompanions.map((row) => {
                    const isCollapsed = collapsedRestoreKeys.has(row.key);
                    const canMutate = row.kind === "bot" ? canMutateBot : canMutateGroup;
                    const label = row.kind === "bot" ? row.bot.name : row.group.title;
                    return (
                      <div
                        key={row.key}
                        className="silan-collapse-row"
                        data-collapsed={isCollapsed ? "true" : undefined}
                      >
                        <div className="flex h-9 items-center justify-between gap-2 rounded-lg px-2 text-xs text-muted-foreground hover:bg-silan-row">
                          <span className="inline-flex min-w-0 items-center gap-2">
                            {row.kind === "bot" ? (
                              <SilanBotAvatar seed={row.bot.avatar.seed} size={22} alt={label} />
                            ) : (
                              <SilanGroupAvatar
                                lead={row.group.lead}
                                members={row.group.members}
                                botsById={row.botsById}
                                size={22}
                              />
                            )}
                            <span className="truncate text-sm text-muted-foreground">{label}</span>
                          </span>
                          <Button
                            type="button"
                            variant="primary-text"
                            size="sm"
                            disabled={!canMutate || pendingRestoreKeys.has(row.key) || isCollapsed}
                            aria-label={gt("Restore {title}", { title: label })}
                            onClick={() => void handleRestoreArchivedCompanion(row)}
                          >
                            {gt("Restore")}
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>
          ) : null}
        </div>
      </ScrollArea>

      {shouldOpenCreateBotDialog(search, customizingProposal) ? (
        <CreateBotDialog
          key={`${customizingProposal?.id ?? "new-bot"}:${search.flow ?? "create"}:${search.tab ?? ""}:${search.templateId ?? ""}:${search.spaceId ?? ""}:${search.groupId ?? ""}`}
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) handleDismissFlowDialog();
          }}
          onCreated={(createdBotId) => {
            dismissedByCompletionRef.current = true;
            void navigate({
              to: "/bots/$botId",
              params: { botId: createdBotId },
              search: silanEnvironmentSearch(search.environmentId),
              replace: true,
            });
          }}
          onNavigateAway={() => {
            dismissedByCompletionRef.current = true;
          }}
          environmentId={environmentId}
          categories={categories}
          providerEntries={providerEntries}
          proposalBot={customizingProposal}
          initialTab={search.flow === "draft" ? "silan" : (search.tab ?? "template")}
          initialTemplateId={search.templateId ?? null}
          initialSpaceId={(search.spaceId as SilanSpaceId | undefined) ?? null}
          autoJoinGroupId={(search.groupId as SilanBotGroupId | undefined) ?? null}
        />
      ) : null}

      {search.flow === "group" ? (
        <CreateGroupDialog
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) handleDismissFlowDialog();
          }}
          onCreated={(createdGroupId) => {
            dismissedByCompletionRef.current = true;
            void navigate({
              to: "/groups/$groupId",
              params: { groupId: createdGroupId },
              search: { ...silanEnvironmentSearch(search.environmentId), panel: "manage" },
              replace: true,
            });
          }}
          environmentId={environmentId}
          bots={bots.filter((bot) => bot.lifecycle === "active")}
          rosterPending={workspace.isPending}
          {...(search.withBotId === undefined ? {} : { initialMemberBotId: search.withBotId })}
        />
      ) : null}

      {keepingBot ? (
        <KeepTemporaryBotDialog
          key={keepingBot.id}
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) handleDismissFlowDialog();
          }}
          environmentId={environmentId}
          bot={keepingBot}
          categories={categories}
        />
      ) : null}
    </SidebarInset>
  );
}
