import type { SilanObjectRef } from "@t3tools/contracts/silan/domain";
import { CommandId } from "@t3tools/contracts";
import { RegistryContext, useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { makeSilanPendingMessage } from "@t3tools/client-runtime/operations/silan";
import {
  silanSteeringStatus,
  hasSilanErrorTag,
  isSilanAccessDenied,
  resolveSilanEnvironment,
} from "@t3tools/client-runtime/state/silan";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanConversation as Conversation,
  SilanConversationId,
  SilanConversationMessage,
  SilanRunId,
} from "@t3tools/contracts/silan/domain";
import { SILAN_MATERIAL_MAX_COUNT } from "@t3tools/contracts/silan/protocol";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { T, useGT, useLocale } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  BookmarkIcon,
  ChevronDownIcon,
  ClockIcon,
  GitForkIcon,
  ListTodoIcon,
  NotebookPenIcon,
  PanelRightIcon,
  PlusIcon,
  SquareIcon,
  SquareMenuIcon,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { environmentCatalog } from "../../connection/catalog";
import { isElectron } from "../../env";
import { useClientSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { randomUUID } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useRightPanelStore } from "../../rightPanelStore";
import { silan, silanDrafts } from "../../state/silan";
import { useEnvironments } from "../../state/environments";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SilanWorkspacePanel } from "./SilanWorkspacePanel";
import { SilanRunActivity } from "./SilanRunActivity";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  readSilanTextAttachment,
  silanComposerAction,
  type SilanSearch,
} from "./SilanConversation.logic";
import { WorkApprovals } from "./WorkApproval";
import { MattersPanel } from "./MattersPanel";
import { MemoryPanel } from "./MemoryPanel";
import { UnderstandingPanel } from "./UnderstandingPanel";

const SilanNotesPanel = lazy(() => import("./SilanNotesPanel"));

export const silanEnvironmentSelectionAtom = Atom.family(
  (environmentId: EnvironmentId | undefined) =>
    Atom.make((get) => {
      const catalog = get(environmentCatalog.catalogValueAtom);
      return resolveSilanEnvironment({
        explicit: environmentId,
        primary: get(primaryEnvironmentIdAtom),
        catalogReady: catalog.isReady,
        environments: new Map(
          [...catalog.entries.keys()].map((id) => [id, get(silan.readinessAtom(id))]),
        ),
      });
    }),
);
type Selection = ReturnType<typeof resolveSilanEnvironment>;
type EnvironmentSelection = Extract<Selection, { environmentId: EnvironmentId | null }>;
const emptyRunStream = Atom.make(null);
const noRun = Atom.make(undefined);
const noCapability = Atom.make(false);
const noTitle = Atom.make(null);
const noConversation = Atom.make(undefined);

const emptyMessages: ReadonlyArray<SilanConversationMessage> = [];

function SilanStatus({ status }: { readonly status: Exclude<Selection["status"], "ready"> }) {
  const gt = useGT();
  const message = {
    loading: gt("Connecting to Silan…"),
    offline: gt("This environment is offline."),
    unsupported: gt("This environment does not support Silan conversations."),
    "access-denied": gt("Silan conversations are available to the environment owner."),
    "select-environment": gt("Choose an environment for Silan."),
  }[status];
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>{message}</EmptyTitle>
      </EmptyHeader>
    </Empty>
  );
}

const panelAvailable = (status: Selection["status"]) => status === "ready" || status === "offline";

type SilanPanel = "history" | "understanding" | "matters" | "memory";

export function SilanConversation({
  search,
  workspace,
}: {
  readonly search: SilanSearch;
  readonly workspace?: ReactNode;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const { environments } = useEnvironments();
  const id = selection.status === "select-environment" ? null : selection.environmentId;
  const selectedEnvironmentKnown = environments.some(
    (environment) => environment.environmentId === id,
  );
  const select = (environmentId: EnvironmentId, conversationId?: SilanConversationId) =>
    navigate({
      to: "/silan",
      search: { environmentId, ...(conversationId === undefined ? {} : { conversationId }) },
    });

  const [notesOpen, setNotesOpen] = useState(false);
  const notesSupported = useAtomValue(id === null ? noCapability : silan.notesCapability(id));
  const notesVisible = notesOpen && notesSupported && panelAvailable(selection.status);
  const noteReference = useRightPanelStore((state) =>
    id === null ? null : (state.silanNotesByEnvironment[id]?.reference ?? null),
  );
  const openNotes = () => {
    setPanel(null);
    setNotesOpen(true);
  };

  const [panel, setPanel] = useState<SilanPanel | null>(null);
  const togglePanel = (next: SilanPanel) => setPanel((open) => (open === next ? null : next));
  const canViewMatters = useAtomValue(id === null ? noCapability : silan.mattersCapability(id));
  const canViewMemory = useAtomValue(id === null ? noCapability : silan.memoryCapability(id));
  const canViewUnderstanding = useAtomValue(
    id === null ? noCapability : silan.understandingCapability(id),
  );
  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, "Silan")}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader electron={isElectron}>
        <SilanTopicTitle environmentId={id} conversationId={search.conversationId} />
        <div className="[-webkit-app-region:no-drag] flex min-w-0 items-center gap-1">
          {environments.length > 1 || (!selectedEnvironmentKnown && environments.length > 0) ? (
            <Select
              items={environments.map((environment) => ({
                value: environment.environmentId,
                label: environment.label,
              }))}
              value={selectedEnvironmentKnown ? id : null}
              onValueChange={(value) => {
                if (value !== null) {
                  setPanel(null);
                  setNotesOpen(false);
                  void select(value);
                }
              }}
            >
              <SelectTrigger size="sm" variant="ghost" aria-label={gt("Environment")}>
                <SelectValue placeholder={gt("Choose environment")} />
              </SelectTrigger>
              <SelectPopup>
                {environments.map((environment) => (
                  <SelectItem key={environment.environmentId} value={environment.environmentId}>
                    {environment.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
        </div>
        {id !== null && panelAvailable(selection.status) ? (
          <div className="[-webkit-app-region:no-drag] ms-auto flex shrink-0 items-center gap-1">
            {/* Matters and memory stay here until her sidebar header carries them. */}
            {selection.status === "ready" && canViewMatters ? (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt("Ongoing matters")}
                title={gt("Ongoing matters")}
                aria-expanded={panel === "matters"}
                onClick={() => togglePanel("matters")}
              >
                <ListTodoIcon />
              </Button>
            ) : null}
            {selection.status === "ready" && canViewMemory && search.conversationId ? (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt("Memory")}
                title={gt("Memory")}
                aria-expanded={panel === "memory"}
                onClick={() => togglePanel("memory")}
              >
                <BookmarkIcon />
              </Button>
            ) : null}
            {selection.status === "ready" && canViewUnderstanding && search.conversationId ? (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt("This topic")}
                title={gt("This topic")}
                aria-expanded={panel === "understanding"}
                onClick={() => togglePanel("understanding")}
              >
                <SquareMenuIcon />
              </Button>
            ) : null}
            {selection.status === "ready" ? (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt("Topics")}
                title={gt("Topics")}
                aria-expanded={panel === "history"}
                onClick={() => togglePanel("history")}
              >
                <ClockIcon />
              </Button>
            ) : null}
            {notesSupported ? (
              <Button
                size="icon-sm"
                variant={noteReference ? "secondary" : "ghost"}
                aria-label={gt("Toggle right panel")}
                title={gt("Toggle right panel")}
                aria-expanded={notesVisible && panel === null}
                onClick={() => {
                  if (notesVisible && panel === null) setNotesOpen(false);
                  else openNotes();
                }}
              >
                <PanelRightIcon />
              </Button>
            ) : null}
          </div>
        ) : null}
      </WorkspacePageHeader>
      <div className="flex min-h-0 flex-1">
        {selection.status === "select-environment" || selection.environmentId === null ? (
          <SilanStatus status={selection.status === "ready" ? "loading" : selection.status} />
        ) : (
          <SilanEnvironmentView
            key={JSON.stringify([selection.environmentId, search.conversationId])}
            selection={selection}
            environmentId={selection.environmentId}
            conversationId={search.conversationId ?? null}
            select={select}
            panel={panel}
            closePanel={() => setPanel(null)}
            mattersSupported={canViewMatters}
            memorySupported={canViewMemory}
            understandingSupported={canViewUnderstanding}
            noteReference={notesSupported ? noteReference : null}
          />
        )}
        {id !== null && notesVisible && panel === null ? (
          <Suspense fallback={null}>
            <SilanNotesPanel
              key={id}
              environmentId={id}
              online={selection.status === "ready"}
              onClose={() => setNotesOpen(false)}
            />
          </Suspense>
        ) : panel === null ? (
          workspace
        ) : null}
      </div>
    </SidebarInset>
  );
}

function SilanTopicTitle({
  environmentId,
  conversationId,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly conversationId: SilanConversationId | undefined;
}) {
  const gt = useGT();
  const title = useAtomValue(
    environmentId && conversationId
      ? silan.conversationTitle(environmentId, conversationId)
      : noTitle,
  );
  const conversation = useAtomValue(
    environmentId === null ? noConversation : silan.stateAtom(environmentId),
  )?.details.get(conversationId ?? ("" as SilanConversationId))?.conversation;
  const setTitle = useAtomCommand(silan.setConversationTitle);
  const canRename = useAtomValue(
    environmentId === null
      ? noCapability
      : silan.setConversationTitle.permissionAtom(environmentId),
  );
  const [renaming, setRenaming] = useState(false);
  const shown = title ?? "Silan";
  if (!environmentId || !conversation) {
    return <h1 className="min-w-0 truncate text-sm font-medium">{shown}</h1>;
  }
  if (renaming) {
    const finish = async (next: string) => {
      setRenaming(false);
      const trimmed = next.trim();
      if (!trimmed || trimmed === title) return;
      await setTitle({
        environmentId,
        input: {
          commandId: CommandId.make(randomUUID()),
          conversationId: conversation.id,
          expectedRevision: conversation.revision,
          title: trimmed,
        },
      });
    };
    return (
      <Input
        autoFocus
        size="sm"
        aria-label={gt("Rename")}
        defaultValue={title ?? ""}
        maxLength={256}
        className="max-w-80"
        onBlur={(event) => void finish(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            event.preventDefault();
            setRenaming(false);
          }
        }}
      />
    );
  }
  return (
    <Menu>
      <MenuTrigger
        render={<Button size="sm" variant="ghost" className="min-w-0" />}
        aria-label={shown}
      >
        <h1 className="min-w-0 truncate text-sm font-medium">{shown}</h1>
        <ChevronDownIcon />
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuItem disabled={!canRename} onClick={() => setRenaming(true)}>
          {gt("Rename")}
        </MenuItem>
        {/* Not supported for topics yet; listed so the menu keeps its final shape. */}
        <MenuItem disabled>{gt("Pin")}</MenuItem>
        <MenuItem disabled>{gt("Move to project…")}</MenuItem>
        <MenuItem disabled>{gt("Invite people…")}</MenuItem>
        <MenuItem disabled>{gt("Archive")}</MenuItem>
        <MenuSeparator />
        <MenuItem disabled variant="destructive">
          {gt("Delete")}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

function SilanEnvironmentView({
  selection,
  environmentId,
  conversationId,
  select,
  panel,
  closePanel,
  mattersSupported,
  memorySupported,
  understandingSupported,
  noteReference,
}: {
  readonly selection: EnvironmentSelection;
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId | null;
  readonly select: (id: EnvironmentId, conversationId?: SilanConversationId) => Promise<void>;
  readonly panel: SilanPanel | null;
  readonly closePanel: () => void;
  readonly mattersSupported: boolean;
  readonly memorySupported: boolean;
  readonly understandingSupported: boolean;
  readonly noteReference: SilanObjectRef | null;
}) {
  const gt = useGT();
  const streamAtom = silan.streamErrorAtom(environmentId);
  const streamError = useAtomValue(streamAtom);
  const retryStream = useAtomRefresh(streamAtom);
  const runStreamAtom = conversationId
    ? silan.runStreamError(environmentId)(conversationId)
    : emptyRunStream;
  const runError = useAtomValue(runStreamAtom);
  const retryRunStream = useAtomRefresh(runStreamAtom);
  const status =
    selection.status === "ready" &&
    (streamError === "access-denied" || runError === "access-denied")
      ? "access-denied"
      : selection.status;
  const state = useAtomValue(silan.stateAtom(environmentId));
  const list = useEnvironmentQuery(status === "ready" ? silan.listAtom(environmentId) : null);
  const detail = useEnvironmentQuery(
    status === "ready" && conversationId ? silan.detailAtom(environmentId, conversationId) : null,
  );
  const active = conversationId ? state.details.get(conversationId) : undefined;
  const session = useAtomValue(silan.sessionAtom(environmentId));
  const [deniedSession, setDeniedSession] = useState<typeof session | undefined>(undefined);
  const requestDenied = deniedSession !== undefined && deniedSession === session;
  const onDenied = () => setDeniedSession(session);
  if (
    status === "access-denied" ||
    requestDenied ||
    isSilanAccessDenied(list.failure) ||
    isSilanAccessDenied(detail.failure)
  ) {
    return <SilanStatus status="access-denied" />;
  }
  const newTopic = status === "ready" && conversationId === null;
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {status !== "ready" ? (
          <SilanStatus status={status} />
        ) : newTopic ? null : (
          <SilanTimeline
            environmentId={environmentId}
            conversationId={conversationId}
            messages={active?.messages ?? emptyMessages}
            detailFailure={detail.failure}
            detailError={detail.error !== null}
            retry={detail.refresh}
            onDenied={onDenied}
            pending={
              conversationId !== null && active?.cursor === undefined && detail.error === null
            }
            more={
              conversationId !== null && active?.cursor ? { environmentId, conversationId } : null
            }
          />
        )}
        {status === "ready" || status === "offline" ? (
          <div
            className={
              newTopic
                ? "flex min-h-0 flex-1 flex-col justify-center px-4 pb-16 sm:px-6"
                : "shrink-0 px-4 pb-4 sm:px-6 sm:pb-6"
            }
          >
            <div className="mx-auto w-full max-w-180">
              {newTopic ? <NewTopicGreeting /> : null}
              {(streamError === "failed" || runError === "failed") && status === "ready" ? (
                <div
                  className="mb-2 flex items-center justify-between gap-2 text-sm text-muted-foreground"
                  role="status"
                >
                  <T>Could not sync Silan.</T>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      if (streamError === "failed") retryStream();
                      if (runError === "failed") retryRunStream();
                    }}
                  >
                    <T>Try again</T>
                  </Button>
                </div>
              ) : null}
              {status === "ready" && selection.status === "ready" && !selection.modelConfigured ? (
                <p className="mb-2 text-sm text-muted-foreground">
                  <T>No model is configured. You can still save messages here.</T>
                </p>
              ) : null}
            </div>
            <SilanComposer
              environmentId={environmentId}
              conversationId={conversationId}
              conversation={active?.conversation ?? null}
              modelConfigured={selection.status === "ready" && selection.modelConfigured}
              noteReference={noteReference}
              canSave={
                status === "ready" &&
                state.afterSequence !== undefined &&
                (conversationId === null ||
                  (active?.cursor !== undefined &&
                    !detail.isPending &&
                    active.conversation?.lifecycle === "active"))
              }
              onCreated={(id) => select(environmentId, id)}
              onConflict={detail.refresh}
              onDenied={onDenied}
              pinEnvironment={() => select(environmentId, conversationId ?? undefined)}
            />
          </div>
        ) : null}
      </div>
      {status === "ready" && panel === "matters" && mattersSupported ? (
        <MattersPanel
          environmentId={environmentId}
          conversationId={active?.conversation?.lifecycle === "active" ? conversationId : null}
          messages={active?.messages ?? emptyMessages}
          onClose={closePanel}
        />
      ) : null}
      {status === "ready" && panel === "memory" && conversationId && memorySupported ? (
        <MemoryPanel
          environmentId={environmentId}
          conversationId={conversationId}
          messages={active?.messages ?? emptyMessages}
          canRecord={active?.conversation?.lifecycle === "active"}
          onClose={closePanel}
        />
      ) : null}
      {status === "ready" &&
      panel === "understanding" &&
      conversationId &&
      understandingSupported ? (
        <UnderstandingPanel
          environmentId={environmentId}
          conversationId={conversationId}
          messages={active?.messages ?? emptyMessages}
          editable={active?.conversation?.lifecycle === "active"}
          onClose={closePanel}
        />
      ) : null}
      {status === "ready" && panel === "history" ? (
        <SilanWorkspacePanel title={gt("Topics")} onClose={closePanel}>
          <ScrollArea className="min-h-0 flex-1">
            <div className="flex flex-col gap-1 px-4 pb-4">
              {conversationId !== null ? (
                <Button
                  variant="ghost"
                  onClick={() => {
                    closePanel();
                    void select(environmentId);
                  }}
                >
                  <PlusIcon />
                  {gt("New topic")}
                </Button>
              ) : null}
              {state.conversations.map((conversation) => (
                <Button
                  key={conversation.id}
                  variant={conversationId === conversation.id ? "secondary" : "ghost"}
                  onClick={() => {
                    closePanel();
                    void select(environmentId, conversation.id);
                  }}
                >
                  <ConversationLabel conversation={conversation} />
                </Button>
              ))}
              {list.error ? (
                <Button size="sm" variant="outline" onClick={list.refresh}>
                  <T>Could not load conversations. Try again</T>
                </Button>
              ) : state.conversationCursor === undefined ? (
                <p className="text-sm text-muted-foreground" role="status">
                  <T>Loading conversations…</T>
                </p>
              ) : state.conversations.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  <T>No conversations yet.</T>
                </p>
              ) : null}
              {state.conversationCursor ? (
                <LoadMore
                  command="conversations"
                  target={{ environmentId, input: undefined }}
                  onDenied={onDenied}
                />
              ) : null}
            </div>
          </ScrollArea>
        </SilanWorkspacePanel>
      ) : null}
    </div>
  );
}

function ConversationLabel({ conversation }: { readonly conversation: Conversation }) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (
    <span className="flex w-full min-w-0 items-center justify-between gap-3">
      <span className="truncate">{conversation.title ?? <T>Untitled conversation</T>}</span>
      <span className="shrink-0 text-xs text-muted-foreground">
        {formatDayAwareTimestamp(conversation.updatedAt, timestampFormat)}
      </span>
    </span>
  );
}

function SilanTimeline({
  environmentId,
  conversationId,
  messages,
  detailFailure,
  detailError,
  retry,
  onDenied,
  pending,
  more,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId | null;
  readonly messages: ReadonlyArray<SilanConversationMessage>;
  readonly detailFailure: unknown;
  readonly detailError: boolean;
  readonly retry: () => void;
  readonly onDenied: () => void;
  readonly pending: boolean;
  readonly more: {
    readonly environmentId: EnvironmentId;
    readonly conversationId: SilanConversationId;
  } | null;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const viewport = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [behind, setBehind] = useState(false);
  const newest = messages.at(-1)?.id;
  const canFork = useAtomValue(silan.canFork(environmentId));
  const scrollToEnd = () => {
    const element = viewport.current;
    if (element) element.scrollTop = element.scrollHeight;
  };
  const followEnd = useStableCallback(() => {
    if (follow.current) scrollToEnd();
    else setBehind(true);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows new messages while the viewport is at the bottom
  useLayoutEffect(followEnd, [newest, followEnd]);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-gutter-both"
        ref={viewport}
        onScroll={(event) => {
          const element = event.currentTarget;
          follow.current = element.scrollHeight - element.clientHeight - element.scrollTop < 48;
          if (follow.current) setBehind(false);
        }}
      >
        <div className="min-h-full px-4 py-6 sm:px-6">
          <div className="mx-auto flex min-h-full w-full max-w-180 flex-col gap-6">
            {more ? (
              <LoadMore
                command="messages"
                target={{ environmentId: more.environmentId, input: more.conversationId }}
                onDenied={onDenied}
              />
            ) : null}
            {detailError ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>
                    {hasSilanErrorTag(detailFailure, "SilanConversationNotFoundError")
                      ? gt("This conversation could not be found.")
                      : gt("Could not load this conversation.")}
                  </EmptyTitle>
                  <Button size="sm" variant="outline" onClick={retry}>
                    <T>Try again</T>
                  </Button>
                </EmptyHeader>
              </Empty>
            ) : pending ? (
              <p className="text-sm text-muted-foreground" role="status">
                <T>Loading conversation…</T>
              </p>
            ) : messages.length === 0 ? (
              <Empty className="flex-1">
                <EmptyHeader>
                  <EmptyTitle>
                    <T>Start a conversation</T>
                  </EmptyTitle>
                  <EmptyDescription>
                    <T>Write whatever is on your mind.</T>
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : null}
            {messages.map((message, index) => (
              <div key={message.id} className="flex flex-col gap-6">
                {startsNewDay(messages[index - 1]?.createdAt, message.createdAt) ? (
                  <p className="text-center text-xs text-muted-foreground">
                    {formatDayAwareTimestamp(message.createdAt, timestampFormat)}
                  </p>
                ) : null}
                <article
                  className="group/timeline-row flex items-center justify-end gap-2"
                  aria-label={gt("You")}
                >
                  {conversationId && canFork && message.lifecycle === "active" ? (
                    <span className="opacity-0 group-hover/timeline-row:opacity-100 group-focus-within/timeline-row:opacity-100">
                      <ForkMessage environmentId={environmentId} message={message} />
                    </span>
                  ) : null}
                  <div
                    dir="auto"
                    className="max-w-3/4 rounded-xl bg-muted px-4 py-2 text-base leading-7 wrap-anywhere whitespace-pre-wrap"
                  >
                    {message.content}
                  </div>
                </article>
                {conversationId ? (
                  <SilanResponse
                    environmentId={environmentId}
                    conversationId={conversationId}
                    message={message}
                    followEnd={followEnd}
                    canFork={canFork}
                  />
                ) : null}
              </div>
            ))}
            {conversationId ? (
              <WorkApprovals
                environmentId={environmentId}
                conversationId={conversationId}
                followEnd={followEnd}
              />
            ) : null}
          </div>
        </div>
      </div>
      {behind ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center">
          <Button
            size="sm"
            variant="outline"
            className="pointer-events-auto"
            onClick={() => {
              follow.current = true;
              setBehind(false);
              scrollToEnd();
            }}
          >
            <ArrowDownIcon />
            <T>Jump to latest</T>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function startsNewDay(previous: string | undefined, current: string) {
  return (
    previous === undefined || new Date(previous).toDateString() !== new Date(current).toDateString()
  );
}

function NewTopicGreeting() {
  const locale = useLocale();
  const [now] = useState(() => new Date());
  const today = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(now);
  return (
    <div className="mb-6 flex flex-col gap-1">
      <p className="text-sm text-muted-foreground">{today}</p>
      <p className="text-xl font-medium">
        <T>Write whatever is on your mind.</T>
      </p>
    </div>
  );
}

function ForkMessage({
  environmentId,
  message,
  includeReply,
}: {
  readonly environmentId: EnvironmentId;
  readonly message: SilanConversationMessage;
  readonly includeReply?: true;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const fork = useAtomCommand(silan.forkConversation);
  const [pending, setPending] = useState(false);
  const label = gt("Fork from here");
  const create = async () => {
    if (pending) return;
    setPending(true);
    const result = await fork({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        conversationId: message.conversationId,
        messageId: message.id,
        ...(includeReply === undefined ? {} : { includeReply }),
      },
    });
    setPending(false);
    if (result._tag === "Success") {
      await navigate({
        to: "/silan",
        search: { environmentId, conversationId: result.value.conversation.id },
      });
    }
  };
  return (
    <Button
      size="icon-xs"
      variant="ghost"
      aria-label={label}
      title={label}
      disabled={pending}
      onClick={() => void create()}
    >
      <GitForkIcon />
    </Button>
  );
}

function SilanResponse({
  environmentId,
  conversationId,
  message,
  followEnd,
  canFork,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId;
  readonly canFork: boolean;
  readonly message: SilanConversationMessage;
  readonly followEnd: () => void;
}) {
  const gt = useGT();
  const run = useAtomValue(silan.runSummary(environmentId)(conversationId)(message.id));
  const steering = silanSteeringStatus(message, run);
  if (steering === "pending") {
    return (
      <p className="text-end text-xs text-muted-foreground" role="status">
        <T>Silan will read this next.</T>
      </p>
    );
  }
  if (steering === "consumed") return null;
  if (!run) return null;
  const status =
    run.status === "completed"
      ? null
      : {
          queued: gt("Response queued"),
          running: gt("Responding…"),
          failed: gt("Response failed"),
          interrupted: gt("Response interrupted"),
        }[run.status];
  const failure =
    run.failure === "modelUnavailable"
      ? gt("The selected model is unavailable.")
      : run.failure === "budgetExceeded"
        ? gt("The response reached its generation limit.")
        : run.failure === "accessChanged"
          ? gt("Access changed during this response.")
          : null;
  return (
    // oxlint-disable-next-line t3code/no-untranslated-copy -- product name, never translated
    <article className="group/silan-reply min-w-0 space-y-2" aria-label="Silan">
      {run.materialNames.length ? (
        <p className="text-xs text-muted-foreground">
          <T>Saved text attachments</T>
          {" · "}
          {run.materialNames.join(", ")}
        </p>
      ) : null}
      {status ? (
        <p
          className={
            run.status === "failed" ? "text-xs text-destructive" : "text-xs text-muted-foreground"
          }
          role="status"
        >
          {status}
        </p>
      ) : null}
      {failure ? <p className="text-xs text-muted-foreground">{failure}</p> : null}
      <SilanResponseText
        environmentId={environmentId}
        conversationId={conversationId}
        runId={run.id}
        streaming={run.status === "running"}
        followEnd={followEnd}
        fork={
          canFork && message.lifecycle === "active" ? (
            <ForkMessage environmentId={environmentId} message={message} includeReply />
          ) : undefined
        }
      />
      {run.activity ? <SilanRunActivity activity={run.activity} /> : null}
    </article>
  );
}

function SilanResponseText({
  environmentId,
  conversationId,
  runId,
  streaming,
  followEnd,
  fork,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId;
  readonly runId: SilanRunId;
  readonly streaming: boolean;
  readonly fork?: ReactNode;
  readonly followEnd: () => void;
}) {
  const text = useAtomValue(silan.runText(environmentId)(conversationId)(runId));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows a streamed reply while the viewport is at the bottom
  useLayoutEffect(followEnd, [text, followEnd]);
  return text ? (
    <div>
      <ChatMarkdown
        text={text}
        cwd={undefined}
        isStreaming={streaming}
        parseRawHtml={false}
        embedMedia={false}
        headingLevelOffset={3}
        className="text-base leading-7"
      />
      {fork ? (
        <div className="opacity-0 group-hover/silan-reply:opacity-100 group-focus-within/silan-reply:opacity-100">
          {fork}
        </div>
      ) : null}
    </div>
  ) : null;
}

function LoadMore(
  props:
    | {
        readonly onDenied: () => void;
        readonly command: "conversations";
        readonly target: { readonly environmentId: EnvironmentId; readonly input: undefined };
      }
    | {
        readonly onDenied: () => void;
        readonly command: "messages";
        readonly target: {
          readonly environmentId: EnvironmentId;
          readonly input: SilanConversationId;
        };
      },
) {
  const loadConversations = useAtomCommand(silan.loadMoreConversations);
  const loadMessages = useAtomCommand(silan.loadMoreMessages);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div className="flex flex-col items-center gap-2">
      {failed ? (
        <p role="status" className="text-sm text-muted-foreground">
          <T>Could not load more.</T>
        </p>
      ) : null}
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={async () => {
          setPending(true);
          const result = await (props.command === "conversations"
            ? loadConversations(props.target)
            : loadMessages(props.target));
          if (result._tag === "Failure" && isSilanAccessDenied(squashAtomCommandFailure(result))) {
            props.onDenied();
          } else {
            setFailed(result._tag === "Failure");
          }
          setPending(false);
        }}
      >
        {props.command === "conversations" ? <T>More conversations</T> : <T>Older messages</T>}
      </Button>
    </div>
  );
}

function SilanComposer({
  environmentId,
  conversationId,
  conversation,
  modelConfigured,
  noteReference,
  canSave,
  onCreated,
  onConflict,
  onDenied,
  pinEnvironment,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId | null;
  readonly conversation: Conversation | null;
  readonly modelConfigured: boolean;
  readonly noteReference: SilanObjectRef | null;
  readonly canSave: boolean;
  readonly onCreated: (id: SilanConversationId) => Promise<void>;
  readonly onConflict: () => void;
  readonly onDenied: () => void;
  readonly pinEnvironment: () => Promise<void>;
}) {
  const gt = useGT();
  const router = useRouter();
  const registry = useContext(RegistryContext);
  const draftAtom = silanDrafts.atom(environmentId, conversationId);
  const draft = useAtomValue(draftAtom);
  const canCreate = useAtomValue(silan.createConversation.permissionAtom(environmentId));
  const canAppend = useAtomValue(silan.appendUserMessage.permissionAtom(environmentId));
  const canStop = useAtomValue(silan.stopRun.permissionAtom(environmentId));
  const activeRun = useAtomValue(
    conversationId ? silan.activeRun(environmentId)(conversationId) : noRun,
  );
  const latestRun = useAtomValue(
    conversationId ? silan.latestRun(environmentId)(conversationId) : noRun,
  );
  const canRetry =
    latestRun?.status === "failed" &&
    (latestRun.failure === "modelFailed" ||
      latestRun.failure === "modelUnavailable" ||
      latestRun.failure === "invalidResponse") &&
    !latestRun.activity?.some(({ kind }) => kind !== "tool" && kind !== "inspection");
  const stopRun = useAtomCommand(silan.stopRun);
  const [stopping, setStopping] = useState(false);
  const createConversation = useAtomCommand(silan.createConversation, { reportFailure: false });
  const appendUserMessage = useAtomCommand(silan.appendUserMessage, { reportFailure: false });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const isSaving = useRef(false);
  const pendingMessage =
    draft.pending?._tag === "Create"
      ? draft.pending.input.initialMessage
      : draft.pending && "content" in draft.pending.input
        ? draft.pending.input
        : undefined;
  const attachedNote = draft.pending ? pendingMessage?.noteReference : noteReference;
  const pendingMaterialNames = pendingMessage?.runRequest?.materials.map(({ name }) => name);
  const canSubmit = canSave && (conversationId === null ? canCreate : canAppend);

  async function attach(file: File) {
    setError(null);
    const location = router.state.location;
    const material = await readSilanTextAttachment(file);
    if (!material) {
      setError(gt("Choose a UTF-8 text file up to 32 KB."));
      return;
    }
    silanDrafts.editMaterials(registry, environmentId, conversationId, (materials) =>
      materials.length < SILAN_MATERIAL_MAX_COUNT ? [...materials, material] : materials,
    );
    if (router.state.location === location) await pinEnvironment();
  }

  async function stop() {
    if (!conversationId || !activeRun || !canStop || stopping) return;
    setStopping(true);
    const result = await stopRun({
      environmentId,
      input: { conversationId, runId: activeRun.id, commandId: CommandId.make(randomUUID()) },
    });
    setStopping(false);
    if (result._tag === "Failure" && isSilanAccessDenied(squashAtomCommandFailure(result))) {
      onDenied();
    }
  }

  async function save(continueFromRunId?: SilanRunId) {
    if (!canSubmit || isSaving.current) return;
    const current = registry.get(draftAtom);
    const pending =
      current.pending ??
      (continueFromRunId && conversation
        ? {
            _tag: "Append" as const,
            input: {
              commandId: CommandId.make(randomUUID()),
              conversationId: conversation.id,
              expectedRevision: conversation.revision,
              continueFromRunId,
            },
          }
        : makeSilanPendingMessage({
            conversation,
            text: current.text,
            surface: isElectron ? "desktop" : "web",
            commandId: randomUUID(),
            ...(noteReference ? { noteReference } : {}),
            ...(modelConfigured ? { runRequest: { materials: current.materials ?? [] } } : {}),
          }));
    if (pending === null) return;
    const location = router.state.location;
    const sent =
      pending._tag === "Create"
        ? pending.input.initialMessage
        : "content" in pending.input
          ? pending.input
          : undefined;
    silanDrafts.update(registry, environmentId, conversationId, (draft) => ({ ...draft, pending }));
    isSaving.current = true;
    setSaving(true);
    setError(null);

    const settleDraft = (saved: boolean, createdConversationId?: SilanConversationId) => {
      silanDrafts.settlePending(registry, environmentId, conversationId, {
        commandId: pending.input.commandId,
        saved,
        sentContent: sent?.content,
        sentMaterials: sent?.runRequest?.materials,
        ...(createdConversationId === undefined ? {} : { createdConversationId }),
        canMoveLocalFollowUp: router.state.location === location,
      });
    };

    const result = await (pending._tag === "Create"
      ? createConversation({ environmentId, input: pending.input })
      : appendUserMessage({ environmentId, input: pending.input }));
    isSaving.current = false;
    setSaving(false);
    if (result._tag === "Success") {
      settleDraft(true, pending._tag === "Create" ? result.value.conversation.id : undefined);
      if (pending._tag === "Create" && router.state.location === location) {
        await onCreated(result.value.conversation.id);
      }
      return;
    }
    const failure = squashAtomCommandFailure(result);
    if (isSilanAccessDenied(failure)) {
      onDenied();
      return;
    }
    if (hasSilanErrorTag(failure, "SilanRevisionConflictError")) {
      settleDraft(false);
      onConflict();
      setError(gt("The conversation changed. Try saving again."));
    } else if (
      hasSilanErrorTag(failure, "SilanRunRequestError") &&
      failure &&
      typeof failure === "object" &&
      "reason" in failure
    ) {
      settleDraft(false);
      switch (failure.reason) {
        case "busy":
          setError(gt("Wait for the current response before sending another message."));
          break;
        case "oversizedInput":
          setError(gt("Shorten the message to send it to the model."));
          break;
        case "unconfigured":
          setError(gt("The selected model is unavailable."));
          break;
        case "invalidContinuation":
          onConflict();
          setError(gt("The conversation changed. Try saving again."));
          break;
        default:
          setError(gt("Choose a UTF-8 text file up to 32 KB."));
      }
    } else if (
      hasSilanErrorTag(failure, "SilanValidationError") &&
      failure &&
      typeof failure === "object" &&
      "reason" in failure &&
      failure.reason === "invalidNoteReference"
    ) {
      settleDraft(false);
      setError(gt("The selected note or blocks are unavailable."));
    } else {
      if (
        [
          "SilanValidationError",
          "SilanCommandConflictError",
          "SilanConversationNotFoundError",
        ].some((tag) => hasSilanErrorTag(failure, tag))
      ) {
        settleDraft(false);
      }
      setError(gt("Could not save the message. Your text is still here."));
    }
  }

  const sendDisabled = saving || !canSubmit || (!draft.pending && !draft.text.trim());
  const submitLabel = saving
    ? modelConfigured
      ? gt("Sending…")
      : gt("Saving…")
    : draft.pending
      ? pendingMessage
        ? gt("Confirm previous message")
        : gt("Continue")
      : modelConfigured
        ? gt("Send message")
        : gt("Save message");
  return (
    <form
      ref={form}
      className="mx-auto w-full max-w-180 rounded-xl border border-input bg-background ps-4 pe-3 pt-3 pb-2 text-base leading-7 transition-colors focus-within:border-ring"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {draft.pending ? (
        <div role="status" className="mb-2 rounded-md border p-2 text-sm">
          {pendingMessage ? (
            <>
              <T>
                A previous message is awaiting confirmation. Retry confirms that exact message; your
                edits below are kept separately.
              </T>
              <p className="mt-1 whitespace-pre-wrap">{pendingMessage.content}</p>
            </>
          ) : (
            <T>Continue</T>
          )}
          {pendingMaterialNames?.length ? (
            <p className="mt-1 text-xs text-muted-foreground">{pendingMaterialNames.join(", ")}</p>
          ) : null}
        </div>
      ) : null}
      {attachedNote ? (
        <div className="mb-2 flex items-center gap-2 text-sm text-muted-foreground">
          <NotebookPenIcon className="size-4" />
          {attachedNote.blockIds ? <T>Shared blocks</T> : <T>Shared note</T>}
          {!draft.pending ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() =>
                useRightPanelStore
                  .getState()
                  .updateSilanNotesPanel(environmentId, { reference: null })
              }
            >
              <T>Clear selection</T>
            </Button>
          ) : null}
        </div>
      ) : null}
      <textarea
        aria-label={gt("Message for Silan")}
        placeholder={gt("Write a message…")}
        value={draft.text}
        maxLength={32000}
        rows={1}
        className="block field-sizing-content max-h-64 min-h-7 w-full resize-none bg-transparent text-base leading-7 placeholder:text-muted-foreground focus:outline-none wrap-anywhere"
        onChange={(event) => {
          silanDrafts.setText(registry, environmentId, conversationId, event.target.value);
          if (draft.text === "" && event.target.value !== "") void pinEnvironment();
        }}
        onKeyDown={(event) => {
          // Enter sends and Shift+Enter breaks the line, like other assistants.
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing &&
            event.keyCode !== 229
          ) {
            event.preventDefault();
            form.current?.requestSubmit();
          }
        }}
      />
      {draft.materials?.length ? (
        <ul className="mt-1 flex flex-wrap gap-2">
          {draft.materials.map((material, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- bounded attachment list can contain duplicate filenames
            <li key={index} className="flex min-w-0 items-center gap-1 text-xs">
              <span className="truncate">{material.name}</span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() =>
                  silanDrafts.editMaterials(registry, environmentId, conversationId, (materials) =>
                    materials.filter((_, position) => position !== index),
                  )
                }
              >
                <T>Remove</T>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="mt-2 -ms-1 flex flex-wrap items-center gap-1">
        {modelConfigured ? (
          <>
            <input
              ref={fileInput}
              type="file"
              className="hidden"
              accept=".txt,.md,.csv,.tsv,.json,.log,text/plain,text/markdown,text/csv"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void attach(file);
              }}
            />
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={gt("Attach text")}
              title={gt("Attachments are sent as saved copies.")}
              disabled={(draft.materials?.length ?? 0) >= SILAN_MATERIAL_MAX_COUNT}
              onClick={() => fileInput.current?.click()}
            >
              <PlusIcon />
            </Button>
          </>
        ) : null}
        {error ? (
          <p className="text-sm text-muted-foreground" role="status">
            {error}
          </p>
        ) : null}
        <span className="flex-1" />
        {!activeRun &&
        latestRun &&
        (latestRun.status === "interrupted" || canRetry) &&
        modelConfigured ? (
          <Button
            size="sm"
            variant="ghost"
            type="button"
            disabled={!canSubmit || saving || draft.pending !== null}
            onClick={() => void save(latestRun.id)}
          >
            {canRetry ? <T>Retry response</T> : <T>Continue</T>}
          </Button>
        ) : null}
        {silanComposerAction({
          replying: Boolean(activeRun),
          pending: draft.pending !== null,
          text: draft.text,
        }) === "stop" ? (
          <Button
            size="icon-sm"
            variant="secondary"
            type="button"
            aria-label={gt("Stop")}
            title={gt("Stop")}
            disabled={!canStop || stopping}
            onClick={() => void stop()}
          >
            <SquareIcon className="fill-current" />
          </Button>
        ) : (
          <Button
            size="icon-sm"
            variant={sendDisabled ? "secondary" : "default"}
            type="submit"
            aria-label={submitLabel}
            title={submitLabel}
            aria-busy={saving}
            disabled={sendDisabled}
          >
            <ArrowUpIcon />
          </Button>
        )}
      </div>
    </form>
  );
}
