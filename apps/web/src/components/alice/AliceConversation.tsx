import { RegistryContext, useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { makeAlicePendingMessage } from "@t3tools/client-runtime/operations/alice";
import {
  hasAliceErrorTag,
  isAliceAccessDenied,
  resolveAliceEnvironment,
} from "@t3tools/client-runtime/state/alice";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  AliceConversation as Conversation,
  AliceConversationId,
  AliceConversationMessage,
} from "@t3tools/contracts/alice/domain";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { Code2Icon, HistoryIcon, PlusIcon } from "lucide-react";
import { useContext, useLayoutEffect, useRef, useState } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { environmentCatalog } from "../../connection/catalog";
import { isElectron } from "../../env";
import { useScratchProject } from "../../hooks/useScratchProject";
import { useClientSettings } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { alice, aliceDrafts } from "../../state/alice";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { ComposerSurface } from "../chat/ComposerSurface";
import { MessageAuthorHeading, TimelineRowTimestamp } from "../chat/TimelineRowParts";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { SidebarInset } from "../ui/sidebar";
import { Textarea } from "../ui/textarea";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import type { AliceSearch } from "./AliceConversation.logic";

const selectionAtom = Atom.family((environmentId: EnvironmentId | undefined) =>
  Atom.make((get) => {
    const catalog = get(environmentCatalog.catalogValueAtom);
    return resolveAliceEnvironment({
      explicit: environmentId,
      primary: get(primaryEnvironmentIdAtom),
      catalogReady: catalog.isReady,
      environments: new Map(
        [...catalog.entries.keys()].map((id) => [id, get(alice.readinessAtom(id))]),
      ),
    });
  }),
);
type Selection = ReturnType<typeof resolveAliceEnvironment>;
type EnvironmentSelection = Extract<Selection, { environmentId: EnvironmentId | null }>;
const emptyMessages: ReadonlyArray<AliceConversationMessage> = [];

function AliceStatus({ status }: { readonly status: Exclude<Selection["status"], "ready"> }) {
  const gt = useGT();
  const message = {
    loading: gt("Connecting to Alice…"),
    offline: gt("This environment is offline."),
    unsupported: gt("This environment does not support Alice conversations."),
    "access-denied": gt("Alice conversations are available to the environment owner."),
    "select-environment": gt("Choose an environment for Alice."),
  }[status];
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>{message}</EmptyTitle>
      </EmptyHeader>
    </Empty>
  );
}

export function AliceConversation({ search }: { readonly search: AliceSearch }) {
  const gt = useGT();
  const navigate = useNavigate();
  const selection = useAtomValue(selectionAtom(search.environmentId));
  const { environments } = useEnvironments();
  const projects = useProjects();
  const { scratchEnvironmentId } = useScratchProject();
  const canStartCode =
    projects.some((project) => project.archivedAt == null) || scratchEnvironmentId(null) !== null;
  const id = selection.status === "select-environment" ? null : selection.environmentId;
  const selectedEnvironmentKnown = environments.some(
    (environment) => environment.environmentId === id,
  );
  const select = (environmentId: EnvironmentId, conversationId?: AliceConversationId) =>
    navigate({
      to: "/alice",
      search: { environmentId, ...(conversationId === undefined ? {} : { conversationId }) },
    });

  const [historyOpen, setHistoryOpen] = useState(false);
  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, "Alice")}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader electron={isElectron}>
        <h1 className="text-sm font-semibold">Alice</h1>
        <div className="[-webkit-app-region:no-drag] flex min-w-0 items-center gap-1">
          {environments.length > 1 || (!selectedEnvironmentKnown && environments.length > 0) ? (
            <Select
              items={environments.map((environment) => ({
                value: environment.environmentId,
                label: environment.label,
              }))}
              value={selectedEnvironmentKnown ? id : null}
              onValueChange={(value) => {
                if (value !== null) void select(value);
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
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              openCommandPalette({ open: canStartCode ? "new-thread-in" : "add-project" })
            }
          >
            <Code2Icon />
            <T>Code work</T>
          </Button>
        </div>
        {id !== null && selection.status === "ready" ? (
          <div className="[-webkit-app-region:no-drag] ms-auto flex shrink-0 items-center gap-1">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt("Conversations")}
              title={gt("Conversations")}
              onClick={() => setHistoryOpen(true)}
            >
              <HistoryIcon />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt("New Alice conversation")}
              title={gt("New Alice conversation")}
              onClick={() => void select(id)}
            >
              <PlusIcon />
            </Button>
          </div>
        ) : null}
      </WorkspacePageHeader>
      {selection.status === "select-environment" || selection.environmentId === null ? (
        <AliceStatus status={selection.status === "ready" ? "loading" : selection.status} />
      ) : (
        <AliceEnvironmentView
          key={JSON.stringify([selection.environmentId, search.conversationId])}
          selection={selection}
          environmentId={selection.environmentId}
          conversationId={search.conversationId ?? null}
          select={select}
          historyOpen={historyOpen}
          setHistoryOpen={setHistoryOpen}
        />
      )}
    </SidebarInset>
  );
}

function AliceEnvironmentView({
  selection,
  environmentId,
  conversationId,
  select,
  historyOpen,
  setHistoryOpen,
}: {
  readonly selection: EnvironmentSelection;
  readonly environmentId: EnvironmentId;
  readonly conversationId: AliceConversationId | null;
  readonly select: (id: EnvironmentId, conversationId?: AliceConversationId) => Promise<void>;
  readonly historyOpen: boolean;
  readonly setHistoryOpen: (open: boolean) => void;
}) {
  const gt = useGT();
  const streamAtom = alice.streamErrorAtom(environmentId);
  const streamError = useAtomValue(streamAtom);
  const retryStream = useAtomRefresh(streamAtom);
  const status =
    selection.status === "ready" && streamError === "access-denied"
      ? "access-denied"
      : selection.status;
  const state = useAtomValue(alice.stateAtom(environmentId));
  const list = useEnvironmentQuery(status === "ready" ? alice.listAtom(environmentId) : null);
  const detail = useEnvironmentQuery(
    status === "ready" && conversationId ? alice.detailAtom(environmentId, conversationId) : null,
  );
  const active = conversationId ? state.details.get(conversationId) : undefined;
  const session = useAtomValue(alice.sessionAtom(environmentId));
  const [deniedSession, setDeniedSession] = useState<typeof session | undefined>(undefined);
  const requestDenied = deniedSession !== undefined && deniedSession === session;
  const onDenied = () => setDeniedSession(session);
  if (
    status === "access-denied" ||
    requestDenied ||
    isAliceAccessDenied(list.failure) ||
    isAliceAccessDenied(detail.failure)
  ) {
    return <AliceStatus status="access-denied" />;
  }
  return (
    <>
      {status !== "ready" ? (
        <AliceStatus status={status} />
      ) : (
        <AliceTimeline
          messages={active?.messages ?? emptyMessages}
          title={active?.conversation?.title ?? null}
          detailFailure={detail.failure}
          detailError={detail.error !== null}
          retry={detail.refresh}
          onDenied={onDenied}
          pending={conversationId !== null && active?.cursor === undefined && detail.error === null}
          more={
            conversationId !== null && active?.cursor ? { environmentId, conversationId } : null
          }
        />
      )}
      {status === "ready" || status === "offline" ? (
        <div className="shrink-0 px-4 pb-4 sm:px-6 sm:pb-6">
          <div className="mx-auto w-full max-w-(--chat-content-max-width)">
            {streamError === "failed" && status === "ready" ? (
              <div
                className="mb-2 flex items-center justify-between gap-2 text-sm text-muted-foreground"
                role="status"
              >
                <T>Could not sync Alice.</T>
                <Button size="sm" variant="ghost" onClick={retryStream}>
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
          <AliceComposer
            environmentId={environmentId}
            conversationId={conversationId}
            conversation={active?.conversation ?? null}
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
      {status === "ready" ? (
        <Sheet open={historyOpen} onOpenChange={setHistoryOpen}>
          <SheetPopup aria-label={gt("Conversations")}>
            <SheetHeader>
              <SheetTitle>
                <T>Conversations</T>
              </SheetTitle>
            </SheetHeader>
            <ScrollArea className="min-h-0 flex-1">
              <div className="flex flex-col gap-1 px-4 pb-4">
                {state.conversations.map((conversation) => (
                  <Button
                    key={conversation.id}
                    variant={conversationId === conversation.id ? "secondary" : "ghost"}
                    onClick={() => {
                      setHistoryOpen(false);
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
          </SheetPopup>
        </Sheet>
      ) : null}
    </>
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

function AliceTimeline({
  messages,
  title,
  detailFailure,
  detailError,
  retry,
  onDenied,
  pending,
  more,
}: {
  readonly messages: ReadonlyArray<AliceConversationMessage>;
  readonly title: string | null;
  readonly detailFailure: unknown;
  readonly detailError: boolean;
  readonly retry: () => void;
  readonly onDenied: () => void;
  readonly pending: boolean;
  readonly more: {
    readonly environmentId: EnvironmentId;
    readonly conversationId: AliceConversationId;
  } | null;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const viewport = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const newest = messages.at(-1)?.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows new messages while the scroll viewport is already at the bottom
  useLayoutEffect(() => {
    const element = viewport.current;
    if (newest && element && follow.current) element.scrollTop = element.scrollHeight;
  }, [newest]);
  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-gutter-both"
      ref={viewport}
      onScroll={(event) => {
        const element = event.currentTarget;
        follow.current = element.scrollHeight - element.clientHeight - element.scrollTop < 48;
      }}
    >
      <div className="mx-auto flex min-h-full w-full max-w-(--chat-content-max-width) flex-col gap-4 px-4 py-6 sm:px-6">
        {title ? <h2 className="text-lg font-semibold">{title}</h2> : null}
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
                {hasAliceErrorTag(detailFailure, "AliceConversationNotFoundError")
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
        {messages.map((message) => (
          <article
            key={message.id}
            className="group/timeline-row flex items-center justify-end gap-2"
          >
            <MessageAuthorHeading>{gt("You")}</MessageAuthorHeading>
            <TimelineRowTimestamp timestampFormat={timestampFormat} createdAt={message.createdAt} />
            <div
              dir="auto"
              className="max-w-4/5 rounded-2xl bg-muted px-4 py-2 text-sm wrap-anywhere whitespace-pre-wrap"
            >
              {message.content}
            </div>
          </article>
        ))}
      </div>
    </div>
  );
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
          readonly input: AliceConversationId;
        };
      },
) {
  const loadConversations = useAtomCommand(alice.loadMoreConversations);
  const loadMessages = useAtomCommand(alice.loadMoreMessages);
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
          if (result._tag === "Failure" && isAliceAccessDenied(squashAtomCommandFailure(result))) {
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

function AliceComposer({
  environmentId,
  conversationId,
  conversation,
  canSave,
  onCreated,
  onConflict,
  onDenied,
  pinEnvironment,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: AliceConversationId | null;
  readonly conversation: Conversation | null;
  readonly canSave: boolean;
  readonly onCreated: (id: AliceConversationId) => Promise<void>;
  readonly onConflict: () => void;
  readonly onDenied: () => void;
  readonly pinEnvironment: () => Promise<void>;
}) {
  const gt = useGT();
  const router = useRouter();
  const registry = useContext(RegistryContext);
  const draftAtom = aliceDrafts.atom(environmentId, conversationId);
  const draft = useAtomValue(draftAtom);
  const canCreate = useAtomValue(alice.createConversation.permissionAtom(environmentId));
  const canAppend = useAtomValue(alice.appendUserMessage.permissionAtom(environmentId));
  const createConversation = useAtomCommand(alice.createConversation, { reportFailure: false });
  const appendUserMessage = useAtomCommand(alice.appendUserMessage, { reportFailure: false });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const isSaving = useRef(false);
  const canSubmit = canSave && (conversationId === null ? canCreate : canAppend);

  async function save() {
    if (!canSubmit || isSaving.current) return;
    const current = registry.get(draftAtom);
    const pending =
      current.pending ??
      makeAlicePendingMessage({
        conversation,
        text: current.text,
        surface: isElectron ? "desktop" : "web",
        commandId: randomUUID(),
      });
    if (pending === null) return;
    const location = router.state.location;
    const sent =
      pending._tag === "Create" ? pending.input.initialMessage?.content : pending.input.content;
    aliceDrafts.update(registry, environmentId, conversationId, (draft) => ({ ...draft, pending }));
    isSaving.current = true;
    setSaving(true);
    setError(null);

    const settleDraft = (saved: boolean) => {
      aliceDrafts.update(registry, environmentId, conversationId, (draft) =>
        draft.pending?.input.commandId !== pending.input.commandId
          ? draft
          : { text: saved && draft.text === sent ? "" : draft.text, pending: null },
      );
    };

    const result = await (pending._tag === "Create"
      ? createConversation({ environmentId, input: pending.input })
      : appendUserMessage({ environmentId, input: pending.input }));
    isSaving.current = false;
    setSaving(false);
    if (result._tag === "Success") {
      settleDraft(true);
      if (pending._tag === "Create" && router.state.location === location) {
        aliceDrafts.update(registry, environmentId, result.value.conversation.id, (target) => ({
          ...target,
          text: registry.get(draftAtom).text || target.text,
        }));
        aliceDrafts.update(registry, environmentId, conversationId, (draft) => ({
          ...draft,
          text: "",
        }));
        await onCreated(result.value.conversation.id);
      }
      return;
    }
    const failure = squashAtomCommandFailure(result);
    if (isAliceAccessDenied(failure)) {
      onDenied();
      return;
    }
    if (hasAliceErrorTag(failure, "AliceRevisionConflictError")) {
      settleDraft(false);
      onConflict();
      setError(gt("The conversation changed. Try saving again."));
    } else {
      if (
        [
          "AliceValidationError",
          "AliceCommandConflictError",
          "AliceConversationNotFoundError",
        ].some((tag) => hasAliceErrorTag(failure, tag))
      ) {
        settleDraft(false);
      }
      setError(gt("Could not save the message. Your text is still here."));
    }
  }

  return (
    <ComposerSurface.Shell>
      <ComposerSurface.Host>
        <form
          ref={form}
          className="p-3"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          {draft.pending ? (
            <div role="status" className="mb-2 rounded-md border p-2 text-sm">
              <T>
                A previous message is awaiting confirmation. Retry confirms that exact message; your
                edits below are kept separately.
              </T>
              <p className="mt-1 whitespace-pre-wrap">
                {draft.pending._tag === "Create"
                  ? draft.pending.input.initialMessage?.content
                  : draft.pending.input.content}
              </p>
            </div>
          ) : null}
          <Textarea
            aria-label={gt("Message for Alice")}
            placeholder={gt("Write a message…")}
            value={draft.text}
            maxLength={32000}
            unstyled
            rows={2}
            onChange={(event) => {
              aliceDrafts.setText(registry, environmentId, conversationId, event.target.value);
              if (draft.text === "" && event.target.value !== "") void pinEnvironment();
            }}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.nativeEvent.isComposing &&
                event.keyCode !== 229 &&
                (event.metaKey || event.ctrlKey)
              ) {
                event.preventDefault();
                form.current?.requestSubmit();
              }
            }}
          />
          <div className="mt-1 flex items-center justify-end gap-2">
            {error ? (
              <p className="me-auto text-sm text-muted-foreground" role="status">
                {error}
              </p>
            ) : null}
            <Button
              size="sm"
              type="submit"
              disabled={saving || !canSubmit || (!draft.pending && !draft.text.trim())}
            >
              {saving ? (
                <T>Saving…</T>
              ) : draft.pending ? (
                <T>Confirm previous message</T>
              ) : (
                <T>Save message</T>
              )}
            </Button>
          </div>
        </form>
      </ComposerSurface.Host>
    </ComposerSurface.Shell>
  );
}
