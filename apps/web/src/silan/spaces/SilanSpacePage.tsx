import { useAtomValue } from "@effect/atom-react";
import {
  emptySilanState,
  resolveSilanSidebarProjects,
  SILAN_FLOWER_PATH,
} from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId, type ProjectId } from "@t3tools/contracts";
import type { SilanBotId } from "@t3tools/contracts/silan/bots";
import type { SilanConversationId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type { SilanListNotesInput, SilanNotePage } from "@t3tools/contracts/silan/notes";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  EllipsisIcon,
  FileTextIcon,
  FolderGit2Icon,
  FolderIcon,
  MessageCircleIcon,
  PauseIcon,
  PencilIcon,
  PinIcon,
  PlayIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { SilanComposer } from "../../components/silan/SilanConversation";
import { Button, InlineButton } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { ScrollArea } from "../../components/ui/scroll-area";
import { SidebarInset } from "../../components/ui/sidebar";
import { Textarea } from "../../components/ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { cn, randomUUID } from "../../lib/utils";
import { useDelegatedUnderParent, useProjects, useVisibleThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment } from "../../state/vcs";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { navigateToSilanCompanion } from "../shell/silanCompanionNavigation";
import {
  rememberSilanRouteSelection,
  silanEnvironmentSelectionAtom,
  useSilanShellEnvironmentState,
} from "../shell/silanShellState";
import { SilanCompanionAvatar } from "../silanAvatars";
import { SilanCreateSpaceDialog, SilanSpaceMountDialog } from "./SilanSpaceMountDialog";
import { SilanSpaceSeal } from "./SilanSpaceSeal";
import {
  isNoteEditedBySilan,
  patchSpaceRouteSearch,
  resolveSpaceActiveTab,
  resolveSpaceDelegationMountState,
  resolveSpaceDialogFromSearch,
  resolveSpacePageLoadState,
  shortenSilanDisplayPath,
  SILAN_SPACE_WORKFLOWS_ENABLED,
  type SilanMountShareTarget,
  type SilanSpaceDialog,
  type SilanSpaceStatus,
  type SilanSpaceTab,
  type SilanSpaceWorkflowStub,
  type SpaceRouteSearch,
} from "./silanSpaces.logic";
import { useSilanSpacesState } from "./silanSpacesState";
import { openSilanNote, silanEnvironmentSearch } from "../shell/silanNavigation";

const noCapabilityAtom = Atom.make(false);
const emptySilanStateAtom = Atom.make(emptySilanState);
const emptyBotRosterAtom = Atom.make(
  AsyncResult.initial<import("@t3tools/contracts/silan/bots").SilanGetBotRosterResult>(),
);
const emptyEnvironmentWorksAtom = Atom.make<
  ReadonlyArray<import("@t3tools/contracts/silan/work").SilanWork>
>([]);
const emptyNotesInput: SilanListNotesInput = { lifecycle: "active" };

function SpaceMountItemRow({
  environmentId,
  projectId,
  title,
  workspaceRoot,
  missing,
  siblingSpaces,
  onNavigateSpace,
  onManageMounts,
  onUnmount,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly missing: boolean;
  readonly siblingSpaces: ReadonlyArray<SilanMountShareTarget>;
  readonly onNavigateSpace: (spaceId: string) => void;
  readonly onManageMounts: () => void;
  readonly onUnmount: () => void;
}) {
  const gt = useGT();
  const gitStatus = useEnvironmentQuery(
    workspaceRoot && !missing
      ? vcsEnvironment.status({
          environmentId,
          input: { cwd: workspaceRoot, includeRemote: false },
        })
      : null,
  );
  const branchName = gitStatus.data?.isRepo ? gitStatus.data.refName : null;
  const shortenedPath = shortenSilanDisplayPath(workspaceRoot);

  return (
    <div
      data-silan-space-mount-row={projectId}
      className="flex items-center justify-between gap-3 rounded-xl border border-border/75 bg-background px-3.5 py-2.5"
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <FolderIcon
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-muted-foreground"
          strokeWidth={1.5}
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="truncate text-sm font-medium text-foreground">{title}</span>
            {branchName ? (
              <span
                data-silan-mono=""
                className="shrink-0 text-xs font-normal text-muted-foreground"
              >
                {branchName}
              </span>
            ) : null}
            {missing ? (
              <span className="rounded-full bg-silan-ochre-surface px-2 py-0.5 text-2xs text-silan-ochre-foreground">
                <T>Path unavailable</T>
              </span>
            ) : null}
            {siblingSpaces.map((sibling) => (
              <button
                key={sibling.spaceId}
                type="button"
                onClick={() => onNavigateSpace(sibling.spaceId)}
                className="inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                <span aria-hidden="true">·</span>
                <span>{gt("Also mounted in “{space}”", { space: sibling.spaceTitle })}</span>
                <ArrowUpRightIcon aria-hidden="true" className="size-2.5" />
              </button>
            ))}
          </div>
          {shortenedPath ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span
                    data-silan-mono=""
                    className="block max-w-full truncate text-2xs font-normal text-muted-foreground"
                  />
                }
              >
                {shortenedPath}
              </TooltipTrigger>
              <TooltipPopup side="bottom">{workspaceRoot}</TooltipPopup>
            </Tooltip>
          ) : null}
        </div>
      </div>

      <Menu>
        <MenuTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("Mount options for {name}", { name: title })}
            />
          }
        >
          <EllipsisIcon strokeWidth={1.5} />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={onManageMounts}>
            <T>Manage mounts…</T>
          </MenuItem>
          <MenuSeparator />
          <MenuItem variant="destructive" onClick={onUnmount}>
            <T>Unmount from this space</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}

function SpaceWorkflowsSection({
  workflows,
}: {
  readonly workflows: ReadonlyArray<SilanSpaceWorkflowStub>;
}) {
  return (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between">
        <h2 className="text-xs font-medium text-muted-foreground">
          <T>Workflows</T>
        </h2>
      </div>
      {workflows.length === 0 ? (
        <div className="rounded-xl bg-silan-mist px-4 py-3 text-xs text-muted-foreground">
          <T>No workflows configured in this space yet.</T>
        </div>
      ) : (
        <div className="space-y-1.5">
          {workflows.map((wf) => (
            <div
              key={wf.id}
              className="flex items-center justify-between rounded-lg border border-border/70 px-3 py-2 text-xs"
            >
              <span className="font-medium text-foreground">{wf.title}</span>
              <span className="text-muted-foreground">{wf.scheduleLabel}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function SilanSpacePage({
  spaceId,
  search,
}: {
  readonly spaceId: string;
  readonly search: SpaceRouteSearch;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const router = useRouter();

  const { now: shellNow } = useSilanShellEnvironmentState();
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const environmentId = selection.status === "select-environment" ? null : selection.environmentId;
  const ready = environmentId !== null && selection.status === "ready";

  const {
    spaces,
    isPending: spacesPending,
    mountableProjects,
    mountSharingMap,
    assignConversationToSpace,
    setSpaceStatus,
    updateSpaceMeta,
    updateSpaceProgress,
    setSpaceMounts,
    createAndAttachLocalMount,
    unmountFromSpace,
    setNoteSpace,
    toggleSpaceBot,
  } = useSilanSpacesState(environmentId);

  const allProjects = useProjects();
  const allThreads = useVisibleThreadShells();
  const delegatedUnderParentKeys = useDelegatedUnderParent();

  const envProjects =
    environmentId === null
      ? []
      : allProjects.filter(
          (project) =>
            project.environmentId === environmentId && !project.archivedAt && !project.isScratch,
        );
  const envThreads =
    environmentId === null
      ? []
      : allThreads.filter((thread) => thread.environmentId === environmentId);

  const silanState = useAtomValue(ready ? silan.stateAtom(environmentId) : emptySilanStateAtom);
  useEnvironmentQuery(ready ? silan.listAtom(environmentId) : null);

  const notesSupported = useAtomValue(
    ready ? silan.notesCapability(environmentId) : noCapabilityAtom,
  );
  const notesQuery = useEnvironmentQuery(
    ready && notesSupported ? silan.notes.list({ environmentId, input: emptyNotesInput }) : null,
  );
  const allNotes: ReadonlyArray<SilanNotePage> = notesQuery.data?.pages ?? [];

  const memorySupported = useAtomValue(
    ready ? silan.memoryCapability(environmentId) : noCapabilityAtom,
  );
  const memoryQuery = useEnvironmentQuery(
    ready && memorySupported ? silan.memoryAtom(environmentId, null) : null,
  );
  const allMemories = memoryQuery.data?.entries ?? [];
  const canSaveMessage = useAtomValue(
    ready ? silan.createConversation.permissionAtom(environmentId) : noCapabilityAtom,
  );

  const botRosterResult = useAtomValue(
    ready ? silan.botRosterAtom(environmentId) : emptyBotRosterAtom,
  );
  const botRoster = AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value : null;
  const environmentWorks = useAtomValue(
    ready ? silan.environmentWorksAtom(environmentId) : emptyEnvironmentWorksAtom,
  );

  const mutateNotes = useAtomCommand(silan.notes.mutate, { reportFailure: false });

  const space = spaces.find((s) => s.id === spaceId) ?? null;

  const activeTab = resolveSpaceActiveTab(search.tab);
  const activeDialog = resolveSpaceDialogFromSearch(search);
  const mountDialogOpen = activeDialog === "mount";
  const editMetaOpen = activeDialog === "edit";

  const updateSpaceSearch = (patch: {
    readonly tab?: SilanSpaceTab | undefined;
    readonly dialog?: SilanSpaceDialog | null | undefined;
  }) => {
    void navigate({
      to: "/spaces/$spaceId",
      params: { spaceId },
      replace: true,
      search: patchSpaceRouteSearch(search, patch),
    });
  };

  const setActiveTab = (tab: SilanSpaceTab) => {
    updateSpaceSearch({ tab });
  };

  const setMountDialogOpen = (open: boolean) => {
    updateSpaceSearch({ dialog: open ? "mount" : null });
  };

  const setEditMetaOpen = (open: boolean) => {
    updateSpaceSearch({ dialog: open ? "edit" : null });
  };

  const [editingGoal, setEditingGoal] = useState(false);
  const [goalDraft, setGoalDraft] = useState("");
  const [editingProgress, setEditingProgress] = useState(false);
  const [whereDraft, setWhereDraft] = useState("");
  const [blockedDraft, setBlockedDraft] = useState("");
  const [nextStepDraft, setNextStepDraft] = useState("");

  const [selectedMountId, setSelectedMountId] = useState<ProjectId | null>(null);

  const loadState = resolveSpacePageLoadState({
    selectionStatus: selection.status,
    environmentId,
    hasSpace: space !== null,
    spacesPending,
  });

  if (loadState === "loading") {
    return (
      <SidebarInset aria-busy="true" className="flex h-dvh min-h-0 flex-col overflow-hidden">
        <WorkspacePageHeader electron={isElectron}>
          <h1 className="text-sm font-medium text-foreground">
            <T>Space</T>
          </h1>
        </WorkspacePageHeader>
        <div
          role="status"
          data-silan-space-loading=""
          className="flex flex-1 items-center justify-center px-6 text-center"
        >
          <p className="text-sm text-muted-foreground">
            <T>Loading space…</T>
          </p>
        </div>
      </SidebarInset>
    );
  }

  if (loadState === "not-found" || !space || environmentId === null) {
    return (
      <SidebarInset className="flex h-dvh min-h-0 flex-col overflow-hidden">
        <WorkspacePageHeader electron={isElectron}>
          <h1 className="text-sm font-medium text-foreground">
            <T>Space</T>
          </h1>
        </WorkspacePageHeader>
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <p className="text-sm text-muted-foreground">
            <T>This space wasn’t found or isn’t available in the current environment.</T>
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void navigate({
                to: "/silan",
                ...(search.environmentId
                  ? { search: { environmentId: search.environmentId } }
                  : {}),
              })
            }
          >
            <T>Back to Silan</T>
          </Button>
        </div>
      </SidebarInset>
    );
  }

  const projectRows = resolveSilanSidebarProjects({
    now: shellNow,
    offline: selection.status === "offline",
    projects: envProjects,
    threads: envThreads,
    works: environmentWorks,
    ...(botRoster
      ? {
          bots: botRoster.bots,
          botDecisions: botRoster.pendingDecisions,
          projectGovernance: botRoster.projectGovernance,
          threadAssignments: botRoster.threadAssignments,
        }
      : {}),
    delegatedUnderParentKeys,
  });

  const resolvedMounts = space.mounts.map((mount) => {
    const fallbackProject = envProjects.find((p) => p.id === mount.projectId);
    const title = mount.label ?? mount.repoTitle ?? fallbackProject?.title ?? mount.projectId;
    const workspaceRoot = mount.workspaceRoot ?? fallbackProject?.workspaceRoot ?? "";
    const row = projectRows.find((r) => r.id === mount.projectId) ?? null;
    return {
      mount,
      projectId: mount.projectId,
      title,
      workspaceRoot,
      row,
    };
  });

  const spaceRingState =
    space.status === "completed" || space.status === "abandoned"
      ? "idle"
      : (resolvedMounts.find((m) => m.row && m.row.ringState !== "idle")?.row?.ringState ?? "idle");

  const groupConversationIds = new Set(
    (botRoster?.groups ?? []).flatMap((g) => (g.conversationId ? [g.conversationId] : [])),
  );

  const spaceTopics = silanState.conversations.filter(
    (c) => c.lifecycle === "active" && c.spaceId === space.id && !groupConversationIds.has(c.id),
  );

  const looseTopics = silanState.conversations.filter(
    (c) =>
      c.lifecycle === "active" &&
      (c.spaceId === null || c.spaceId === undefined) &&
      !groupConversationIds.has(c.id),
  );

  const spaceNotes = allNotes.filter((n) => n.spaceId === space.id);
  const unlinkedNotes = allNotes.filter((n) => n.spaceId !== space.id);

  const rosterBots = botRoster?.bots ?? [];
  const spaceBots = rosterBots.filter((b) => space.botIds.includes(b.id));
  const availableBots = rosterBots.filter(
    (b) =>
      !space.botIds.includes(b.id) &&
      (b.tenancy !== "temporary" || b.spaceId === null || b.spaceId === space.id),
  );

  const delegationMountState = resolveSpaceDelegationMountState(space.mountProjectIds);
  const effectiveMountId =
    selectedMountId && space.mountProjectIds.includes(selectedMountId)
      ? selectedMountId
      : (space.mountProjectIds[0] ?? null);
  const effectiveMount = resolvedMounts.find((m) => m.projectId === effectiveMountId) ?? null;

  const statusLabels: Record<SilanSpaceStatus, string> = {
    active: gt("Active", { $context: "silan space status" }),
    paused: gt("Paused", { $context: "silan space status" }),
    completed: gt("Completed", { $context: "silan space status" }),
    abandoned: gt("Set aside", { $context: "silan space status" }),
  };

  const statusDotClass: Record<SilanSpaceStatus, string> = {
    active: "bg-silan-ok",
    paused: "bg-silan-ochre",
    completed: "bg-primary",
    abandoned: "bg-muted-foreground",
  };

  const openTopic = (conversationId: SilanConversationId) => {
    rememberSilanRouteSelection({
      explicitEnvironmentId: search.environmentId,
      resolvedEnvironmentId: environmentId,
      conversationId,
    });
    void navigate({
      to: "/silan",
      search: {
        ...(search.environmentId ? { environmentId: search.environmentId } : {}),
        conversationId,
      },
    });
  };

  const handleCreateSpaceNote = async () => {
    if (!notesSupported) {
      void navigate({
        to: "/notes",
        search: silanEnvironmentSearch(search.environmentId),
      });
      return;
    }
    const newObjectId = `note_${randomUUID().replace(/-/gu, "").slice(0, 16)}` as SilanWorkObjectId;
    const noteTitle = `${space.title} · ${gt("Notes")}`;
    const outcome = await mutateNotes({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        mutations: [
          {
            action: "create",
            objectId: newObjectId,
            spaceId: space.id,
            title: noteTitle,
          },
        ],
      },
    });
    if (outcome._tag === "Success") {
      notesQuery.refresh();
      void openSilanNote(navigate, {
        environmentId,
        explicitEnvironmentId: search.environmentId,
        pageId: newObjectId,
      });
    }
  };

  const handleLinkNote = async (page: SilanNotePage, targetSpaceId: typeof space.id | null) => {
    await setNoteSpace(page, targetSpaceId);
    notesQuery.refresh();
  };

  const beginEditProgress = () => {
    setWhereDraft(space.progress.whereWeAre);
    setBlockedDraft(space.progress.blockedOn ?? "");
    setNextStepDraft(space.progress.nextStep ?? "");
    setEditingProgress(true);
  };

  const saveProgress = async () => {
    await updateSpaceProgress(space.id, {
      whereWeAre: whereDraft,
      blockedOn: blockedDraft,
      nextStep: nextStepDraft,
    });
    setEditingProgress(false);
  };

  const tabs: ReadonlyArray<{ readonly id: SilanSpaceTab; readonly label: string }> = [
    { id: "overview", label: gt("Overview") },
    {
      id: "topics",
      label: spaceTopics.length > 0 ? `${gt("Topics")} · ${spaceTopics.length}` : gt("Topics"),
    },
    {
      id: "notes",
      label: spaceNotes.length > 0 ? `${gt("Notes")} · ${spaceNotes.length}` : gt("Notes"),
    },
    { id: "companions", label: gt("Companions & mounts") },
    ...(SILAN_SPACE_WORKFLOWS_ENABLED
      ? [{ id: "workflows" as const, label: gt("Workflows") }]
      : []),
  ];

  const renderTopicsCard = (limit?: number) => {
    const shownTopics = limit ? spaceTopics.slice(0, limit) : spaceTopics;
    return (
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-medium text-muted-foreground">
            <T>Topics</T>
          </h2>
          <div className="flex items-center gap-1">
            {looseTopics.length > 0 ? (
              <Menu>
                <MenuTrigger
                  render={<Button size="xs" variant="ghost" />}
                  aria-label={gt("Move existing topic into space")}
                >
                  <span>{gt("Add existing")}</span>
                </MenuTrigger>
                <MenuPopup align="end">
                  {looseTopics.slice(0, 8).map((topic) => (
                    <MenuItem
                      key={topic.id}
                      onClick={() => void assignConversationToSpace(topic.id, space.id)}
                    >
                      {topic.title || gt("Untitled topic")}
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
            ) : null}
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                const el = document.querySelector<HTMLTextAreaElement>(
                  "[data-silan-composer-input]",
                );
                el?.focus();
              }}
            >
              <PlusIcon />
              <T>New topic</T>
            </Button>
          </div>
        </div>

        {shownTopics.length === 0 ? null : (
          <div className="divide-y divide-border/60 rounded-xl border border-border/75 bg-background">
            {shownTopics.map((topic) => (
              <div
                key={topic.id}
                className="group/topic flex items-center gap-2.5 px-3 py-2.5 hover:bg-silan-row"
              >
                <button
                  type="button"
                  onClick={() => openTopic(topic.id)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-start outline-none"
                >
                  <MessageCircleIcon
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                  <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                    {topic.title || gt("Untitled topic")}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {formatDayAwareTimestamp(topic.lastMessageAt ?? topic.updatedAt, "locale")}
                  </span>
                </button>
                <span className="opacity-0 group-hover/topic:opacity-100 focus-within:opacity-100">
                  <Menu>
                    <MenuTrigger
                      render={
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label={gt("Topic options")}
                        />
                      }
                    >
                      <EllipsisIcon strokeWidth={1.5} />
                    </MenuTrigger>
                    <MenuPopup align="end">
                      <MenuItem onClick={() => openTopic(topic.id)}>
                        <T>Open topic</T>
                      </MenuItem>
                      <MenuSeparator />
                      <MenuItem onClick={() => void assignConversationToSpace(topic.id, null)}>
                        <T>Move to Other topics</T>
                      </MenuItem>
                    </MenuPopup>
                  </Menu>
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    );
  };

  const renderNotesCard = (limit?: number) => {
    const shownNotes = limit ? spaceNotes.slice(0, limit) : spaceNotes;
    return (
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-medium text-muted-foreground">
            <T>Notes</T>
          </h2>
          <div className="flex items-center gap-1">
            {unlinkedNotes.length > 0 ? (
              <Menu>
                <MenuTrigger
                  render={<Button size="xs" variant="ghost" />}
                  aria-label={gt("Link existing note")}
                >
                  <span>{gt("Link note")}</span>
                </MenuTrigger>
                <MenuPopup align="end">
                  {unlinkedNotes.slice(0, 8).map((page) => (
                    <MenuItem key={page.id} onClick={() => void handleLinkNote(page, space.id)}>
                      {page.title.trim() || gt("Untitled note")}
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
            ) : null}
            <Button size="xs" variant="ghost" onClick={() => void handleCreateSpaceNote()}>
              <PlusIcon />
              <T>New note</T>
            </Button>
          </div>
        </div>

        {shownNotes.length === 0 ? null : (
          <div className="divide-y divide-border/60 rounded-xl border border-border/75 bg-background">
            {shownNotes.map((page) => {
              const editedBySilan = isNoteEditedBySilan(page);
              const cleanTitle = page.title.trim() || gt("Untitled note");
              return (
                <div
                  key={page.id}
                  className="group/note flex items-center gap-2.5 px-3 py-2.5 hover:bg-silan-row"
                >
                  <button
                    type="button"
                    onClick={() =>
                      void openSilanNote(navigate, {
                        environmentId,
                        explicitEnvironmentId: search.environmentId,
                        pageId: page.id,
                      })
                    }
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-start outline-none"
                  >
                    {editedBySilan ? (
                      <span
                        aria-hidden="true"
                        className="h-3.5 w-0.5 shrink-0 rounded-full bg-silan-ochre"
                      />
                    ) : null}
                    <FileTextIcon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                      {cleanTitle}
                    </span>
                    {editedBySilan ? (
                      <span className="shrink-0 text-2xs text-silan-ochre-foreground">Silan</span>
                    ) : null}
                  </button>
                  <span className="opacity-0 group-hover/note:opacity-100 focus-within:opacity-100">
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt("Unlink note from space")}
                      onClick={() => void handleLinkNote(page, null)}
                    >
                      <XIcon strokeWidth={1.5} />
                    </Button>
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>
    );
  };

  const renderCompanionsAndMountsSection = () => (
    <div className="space-y-6">
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-medium text-muted-foreground">
            <T>Companions</T>
          </h2>
          <Menu>
            <MenuTrigger render={<Button size="xs" variant="ghost" />}>
              <PlusIcon />
              <T>Add bot</T>
            </MenuTrigger>
            <MenuPopup align="end">
              {availableBots.map((bot) => (
                <MenuItem
                  key={bot.id}
                  onClick={() => toggleSpaceBot(space.id, bot.id as SilanBotId)}
                >
                  {bot.name}
                </MenuItem>
              ))}
              {availableBots.length > 0 ? <MenuSeparator /> : null}
              <MenuItem
                onClick={() =>
                  navigateToSilanCompanion(
                    router,
                    { kind: "botHub", flow: "create", spaceId: space.id },
                    search.environmentId,
                  )
                }
              >
                <T>New Bot…</T>
              </MenuItem>
              <MenuItem
                onClick={() =>
                  navigateToSilanCompanion(
                    router,
                    { kind: "botHub", flow: "draft", spaceId: space.id },
                    search.environmentId,
                  )
                }
              >
                <T>Ask Silan to draft a bot…</T>
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>

        {spaceBots.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-border/80 px-3.5 py-3 text-xs text-muted-foreground">
            <span>
              <T>Only Silan is in this space right now. Bring in a bot when work splits cleanly.</T>
            </span>
            <InlineButton
              onClick={() =>
                navigateToSilanCompanion(
                  router,
                  { kind: "botHub", flow: "create", spaceId: space.id },
                  search.environmentId,
                )
              }
            >
              <T>New Bot…</T>
            </InlineButton>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {spaceBots.map((bot) => (
              <div
                key={bot.id}
                className="group/bot flex items-center gap-3 rounded-xl border border-border/75 bg-background px-3.5 py-2.5 hover:bg-silan-row"
              >
                <button
                  type="button"
                  onClick={() =>
                    navigateToSilanCompanion(
                      router,
                      { kind: "bot", botId: bot.id },
                      search.environmentId,
                    )
                  }
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-start outline-none"
                >
                  <SilanCompanionAvatar
                    avatar={{
                      seed: bot.avatar.seed,
                      title: bot.name,
                      summary: bot.summary,
                      runnerInstanceId: bot.defaultRunner.instanceId,
                    }}
                    diameterPx={28}
                    state={
                      bot.activity.state === "needsYou"
                        ? "wait"
                        : bot.activity.state === "working" || bot.activity.state === "thinking"
                          ? "work"
                          : bot.activity.state === "failed"
                            ? "err"
                            : "idle"
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-foreground">
                      {bot.name}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {bot.activity.headline ?? bot.summary}
                    </span>
                  </span>
                </button>
                <span className="opacity-0 group-hover/bot:opacity-100 focus-within:opacity-100">
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt("Remove bot from space")}
                    onClick={() => toggleSpaceBot(space.id, bot.id)}
                  >
                    <XIcon strokeWidth={1.5} />
                  </Button>
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-medium text-muted-foreground">
            <T>Mounts</T>
          </h2>
          <Button size="xs" variant="ghost" onClick={() => setMountDialogOpen(true)}>
            <PlusIcon />
            <T>Mount…</T>
          </Button>
        </div>

        {resolvedMounts.length === 0 ? (
          <div
            data-silan-space-zero-mounts=""
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-silan-mist px-4 py-3 text-xs text-muted-foreground"
          >
            <span>
              <T>
                No code repository mounted. Topics and notes work normally, and you can mount one
                whenever a companion needs to inspect or edit files.
              </T>
            </span>
            <InlineButton onClick={() => setMountDialogOpen(true)}>
              <T>Add mount…</T>
            </InlineButton>
          </div>
        ) : (
          <div className="space-y-2">
            {resolvedMounts.map((item) => {
              const siblingSpaces = (mountSharingMap.get(item.projectId) ?? []).filter(
                (s) => s.spaceId !== space.id,
              );
              return (
                <SpaceMountItemRow
                  key={item.mount.id}
                  environmentId={environmentId}
                  projectId={item.projectId}
                  title={item.title}
                  workspaceRoot={item.workspaceRoot}
                  missing={item.mount.missing}
                  siblingSpaces={siblingSpaces}
                  onNavigateSpace={(targetSpaceId) =>
                    void navigate({
                      to: "/spaces/$spaceId",
                      params: { spaceId: targetSpaceId },
                      ...(search.environmentId
                        ? { search: { environmentId: search.environmentId } }
                        : {}),
                    })
                  }
                  onManageMounts={() => setMountDialogOpen(true)}
                  onUnmount={() => void unmountFromSpace(space.id, item.projectId)}
                />
              );
            })}
          </div>
        )}
      </section>
    </div>
  );

  return (
    <SidebarInset
      aria-label={space.title}
      role="main"
      className="flex h-dvh min-h-0 flex-col overflow-hidden"
    >
      <WorkspacePageHeader electron={isElectron}>
        <div className="[-webkit-app-region:no-drag] flex min-w-0 items-center gap-2">
          <SilanSpaceSeal space={space} state={spaceRingState} size="sm" />
          <h1 className="min-w-0 truncate text-sm font-medium text-foreground">{space.title}</h1>

          <Menu>
            <MenuTrigger
              render={
                <button
                  type="button"
                  className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-silan-mist px-2.5 text-xs whitespace-nowrap text-foreground hover:bg-silan-row max-sm:hidden"
                />
              }
            >
              <span
                aria-hidden="true"
                className={cn("size-1.5 rounded-full", statusDotClass[space.status])}
              />
              <span>{statusLabels[space.status]}</span>
              <ChevronDownIcon aria-hidden="true" className="size-3 text-muted-foreground" />
            </MenuTrigger>
            <MenuPopup align="start">
              {(["active", "paused", "completed", "abandoned"] as const).map((st) => (
                <MenuItem key={st} onClick={() => void setSpaceStatus(space.id, st)}>
                  <span
                    aria-hidden="true"
                    className={cn("me-2 inline-block size-1.5 rounded-full", statusDotClass[st])}
                  />
                  <span>{statusLabels[st]}</span>
                  {space.status === st ? <CheckIcon className="ms-auto size-3.5" /> : null}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        </div>

        <div className="[-webkit-app-region:no-drag] ms-auto flex shrink-0 items-center gap-1.5">
          <Button
            size="xs"
            variant="ghost"
            className="max-sm:hidden"
            onClick={() => setMountDialogOpen(true)}
          >
            <FolderGit2Icon className="size-3.5" />
            <span>
              {resolvedMounts.length > 0
                ? gt("Mounts · {count}", { count: resolvedMounts.length })
                : gt("Mount…")}
            </span>
          </Button>
          <Menu>
            <MenuTrigger
              render={<Button size="icon-sm" variant="ghost" aria-label={gt("Space options")} />}
            >
              <EllipsisIcon className="size-4" />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={() => setEditMetaOpen(true)}>
                <PencilIcon className="size-3.5" />
                <T>Edit name & goal…</T>
              </MenuItem>
              <MenuItem onClick={() => void updateSpaceMeta(space.id, { pinned: !space.pinned })}>
                <PinIcon className="size-3.5" />
                {space.pinned ? <T>Unpin space</T> : <T>Pin space</T>}
              </MenuItem>
              <MenuItem onClick={() => setMountDialogOpen(true)}>
                <FolderGit2Icon className="size-3.5" />
                <T>Manage mounts…</T>
              </MenuItem>
              <MenuSeparator />
              {space.status === "active" ? (
                <MenuItem onClick={() => void setSpaceStatus(space.id, "paused")}>
                  <PauseIcon className="size-3.5" />
                  <T>Pause space</T>
                </MenuItem>
              ) : (
                <MenuItem onClick={() => void setSpaceStatus(space.id, "active")}>
                  <PlayIcon className="size-3.5" />
                  <T>Resume space</T>
                </MenuItem>
              )}
              <MenuItem onClick={() => void setSpaceStatus(space.id, "completed")}>
                <CheckIcon className="size-3.5" />
                <T>Mark completed</T>
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      </WorkspacePageHeader>

      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto w-full max-w-180 space-y-5 px-4 pt-4 pb-6 sm:space-y-6 sm:px-6 sm:pt-7 sm:pb-10">
          <header className="flex flex-col items-start gap-2.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
            <div className="flex w-full min-w-0 flex-1 items-start gap-3">
              <SilanSpaceSeal space={space} state={spaceRingState} size="lg" />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 data-silan-display="" className="text-xl font-medium text-foreground">
                    {space.title}
                  </h2>
                </div>

                {editingGoal ? (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      void updateSpaceMeta(space.id, { goal: goalDraft });
                      setEditingGoal(false);
                    }}
                    className="flex items-center gap-2 pt-0.5"
                  >
                    <Input
                      autoFocus
                      size="sm"
                      maxLength={240}
                      value={goalDraft}
                      onChange={(event) => setGoalDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") setEditingGoal(false);
                      }}
                      placeholder={gt("Write a goal")}
                    />
                    <Button type="submit" size="xs">
                      <T>Save</T>
                    </Button>
                  </form>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setGoalDraft(space.goal);
                      setEditingGoal(true);
                    }}
                    className="block cursor-pointer text-start text-sm text-muted-foreground hover:text-foreground"
                  >
                    {space.goal || gt("Add a goal")}
                  </button>
                )}
              </div>
            </div>

            <div
              role="group"
              aria-label={gt("Space status")}
              data-silan-space-status-pills=""
              className="inline-flex shrink-0 flex-wrap items-center gap-0.5 rounded-full bg-silan-mist p-0.5 text-xs"
            >
              {(["active", "paused", "completed", "abandoned"] as const).map((st) => {
                const selected = space.status === st;
                return (
                  <button
                    key={st}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => void setSpaceStatus(space.id, st)}
                    className={cn(
                      "cursor-pointer rounded-full px-2.5 py-1 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                      selected
                        ? "bg-background font-medium text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {statusLabels[st]}
                  </button>
                );
              })}
            </div>
          </header>

          <section
            aria-label={gt("Progress Silan remembers")}
            data-silan-space-progress=""
            className="space-y-3 rounded-xl bg-silan-mist p-4"
          >
            <div className="flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 font-medium text-foreground">
                <svg
                  aria-hidden="true"
                  viewBox="-1.12 -1.12 2.24 2.24"
                  className="size-4 shrink-0 overflow-visible"
                >
                  <path
                    d={SILAN_FLOWER_PATH}
                    fill="none"
                    stroke="var(--color-silan-ochre)"
                    strokeWidth="1.15"
                    vectorEffect="non-scaling-stroke"
                    transform="translate(-0.06 0.06)"
                  />
                  <path
                    d={SILAN_FLOWER_PATH}
                    fill="none"
                    stroke="var(--primary)"
                    strokeWidth="1.35"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
                <span>
                  <T>Progress Silan remembers</T>
                </span>
                <span className="font-normal text-muted-foreground">
                  · {formatDayAwareTimestamp(space.progress.updatedAt, "locale")}
                </span>
              </div>
              {!editingProgress ? (
                <InlineButton tone="muted" onClick={beginEditProgress}>
                  <T>Update or correct</T>
                </InlineButton>
              ) : null}
            </div>

            {editingProgress ? (
              <div className="space-y-2.5 text-xs">
                <div>
                  <label className="mb-1 block text-muted-foreground">
                    <T>Where we are</T>
                  </label>
                  <Textarea
                    rows={2}
                    value={whereDraft}
                    onChange={(event) => setWhereDraft(event.target.value)}
                  />
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-muted-foreground">
                      <T>Blocked on</T>
                    </label>
                    <Input
                      size="sm"
                      value={blockedDraft}
                      onChange={(event) => setBlockedDraft(event.target.value)}
                      placeholder={gt("Nothing blocking right now")}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-muted-foreground">
                      <T>Next step</T>
                    </label>
                    <Input
                      size="sm"
                      value={nextStepDraft}
                      onChange={(event) => setNextStepDraft(event.target.value)}
                      placeholder={gt("Next step")}
                    />
                  </div>
                </div>
                <div className="flex justify-end gap-2 pt-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => setEditingProgress(false)}
                  >
                    <T>Cancel</T>
                  </Button>
                  <Button type="button" size="xs" onClick={() => void saveProgress()}>
                    <T>Save progress</T>
                  </Button>
                </div>
              </div>
            ) : (
              <dl className="space-y-2 text-xs leading-relaxed">
                <div className="flex items-baseline gap-2.5">
                  <dt className="flex w-16 shrink-0 items-center gap-1.5 text-muted-foreground">
                    <span aria-hidden="true" className="size-1.5 rounded-full bg-primary" />
                    <T>Now</T>
                  </dt>
                  <dd className="min-w-0 flex-1 text-foreground">{space.progress.whereWeAre}</dd>
                </div>
                <div className="flex items-baseline gap-2.5">
                  <dt className="flex w-16 shrink-0 items-center gap-1.5 text-muted-foreground">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-1.5 rounded-full",
                        space.progress.blockedOn ? "bg-silan-ochre" : "bg-border",
                      )}
                    />
                    <T>Blocked</T>
                  </dt>
                  <dd
                    className={cn(
                      "min-w-0 flex-1",
                      space.progress.blockedOn
                        ? "text-silan-ochre-foreground"
                        : "text-muted-foreground",
                    )}
                  >
                    {space.progress.blockedOn || gt("No blockers noted")}
                  </dd>
                </div>
                {space.progress.nextStep ? (
                  <div className="flex items-baseline gap-2.5">
                    <dt className="flex w-16 shrink-0 items-center gap-1.5 text-muted-foreground">
                      <span
                        aria-hidden="true"
                        className="size-1.5 rounded-full bg-muted-foreground/70"
                      />
                      <T>Next</T>
                    </dt>
                    <dd className="min-w-0 flex-1 text-foreground">{space.progress.nextStep}</dd>
                  </div>
                ) : null}
              </dl>
            )}
          </section>

          <nav
            aria-label={gt("Space sections")}
            data-silan-space-tabs=""
            data-h-scroll-fade=""
            className="flex items-center gap-4 overflow-x-auto border-b border-border/75 text-xs whitespace-nowrap sm:gap-5"
          >
            {tabs.map((tabItem) => {
              const selected = activeTab === tabItem.id;
              return (
                <button
                  key={tabItem.id}
                  type="button"
                  onClick={() => setActiveTab(tabItem.id)}
                  className={cn(
                    "-mb-px shrink-0 cursor-pointer border-b-2 pb-2.5 font-medium transition-colors",
                    selected
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  {tabItem.label}
                </button>
              );
            })}
          </nav>

          {activeTab === "overview" ? (
            <div className="space-y-7">
              <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                {renderTopicsCard(5)}
                {renderNotesCard(5)}
              </div>
              {renderCompanionsAndMountsSection()}
            </div>
          ) : activeTab === "topics" ? (
            renderTopicsCard()
          ) : activeTab === "notes" ? (
            renderNotesCard()
          ) : activeTab === "companions" ? (
            renderCompanionsAndMountsSection()
          ) : SILAN_SPACE_WORKFLOWS_ENABLED ? (
            <SpaceWorkflowsSection workflows={space.workflows} />
          ) : null}
        </div>
      </ScrollArea>

      <div
        data-silan-space-composer-bar=""
        className="shrink-0 bg-background px-3 pt-1.5 pb-3 sm:px-6 sm:pt-2 sm:pb-5"
      >
        <SilanComposer
          environmentId={environmentId}
          explicitEnvironmentId={search.environmentId}
          conversationId={null}
          draftSpaceId={space.id}
          conversation={null}
          modelConfigured={selection.status === "ready" && selection.modelConfigured}
          noteReference={null}
          notes={allNotes}
          memories={allMemories}
          onOpenNotes={() =>
            void navigate({
              to: "/notes",
              search: silanEnvironmentSearch(search.environmentId),
            })
          }
          onNewTopic={() => {
            const el = document.querySelector<HTMLTextAreaElement>("[data-silan-composer-input]");
            el?.focus();
          }}
          canSave={canSaveMessage}
          onCreated={async (createdId) => {
            openTopic(createdId);
          }}
          onConflict={() => {}}
          onDenied={() => {}}
          pinEnvironment={async () => {}}
          trailingStartSlot={
            delegationMountState.kind === "multiple" ? (
              <Menu>
                <MenuTrigger
                  render={
                    <button
                      type="button"
                      data-silan-pill-chip=""
                      aria-label={gt("Target mount: {mount}", {
                        mount: effectiveMount?.title ?? gt("Choose mount"),
                      })}
                    />
                  }
                >
                  <FolderGit2Icon aria-hidden="true" className="size-3.5 shrink-0" />
                  <span className="max-w-14 truncate sm:max-w-28">
                    {effectiveMount?.title ?? gt("Choose mount")}
                  </span>
                  <ChevronDownIcon aria-hidden="true" className="size-3 opacity-70" />
                </MenuTrigger>
                <MenuPopup align="end" side="top">
                  {resolvedMounts.map((m) => (
                    <MenuItem key={m.projectId} onClick={() => setSelectedMountId(m.projectId)}>
                      <span>{m.title}</span>
                      {m.projectId === effectiveMountId ? (
                        <CheckIcon className="ms-auto size-3.5" />
                      ) : null}
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
            ) : undefined
          }
        />
      </div>

      {mountDialogOpen ? (
        <SilanSpaceMountDialog
          open={mountDialogOpen}
          onOpenChange={setMountDialogOpen}
          environmentId={environmentId}
          spaceId={space.id}
          spaceTitle={space.title}
          currentMountProjectIds={space.mountProjectIds}
          mountableProjects={mountableProjects}
          mountSharingMap={mountSharingMap}
          onSaveMounts={(nextIds) => setSpaceMounts(space.id, nextIds)}
          onCreateAndAttachLocalMount={(input) => createAndAttachLocalMount(space.id, input)}
        />
      ) : null}

      {editMetaOpen ? (
        <SilanCreateSpaceDialog
          mode="edit"
          open={editMetaOpen}
          onOpenChange={setEditMetaOpen}
          initialTitle={space.title}
          initialGoal={space.goal}
          initialMountProjectIds={space.mountProjectIds}
          mountableProjects={mountableProjects}
          mountSharingMap={mountSharingMap}
          onSubmit={async (values) => {
            const metaOutcome = await updateSpaceMeta(space.id, {
              title: values.title,
              goal: values.goal,
            });
            if (!metaOutcome.ok) return metaOutcome;
            return setSpaceMounts(space.id, values.mountProjectIds);
          }}
        />
      ) : null}
    </SidebarInset>
  );
}
