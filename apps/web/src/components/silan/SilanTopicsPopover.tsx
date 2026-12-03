import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type { SilanConversation, SilanConversationId } from "@t3tools/contracts/silan/domain";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { ClockIcon, PinIcon, PinOffIcon, SearchIcon, SquarePenIcon, XIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import {
  flattenGroupedSilanTopics,
  resolveTopicsPopoverActiveIndex,
  resolveTopicsPopoverLoadMoreState,
  stepTopicsPopoverIndex,
} from "../../silan/chat/topicsPopover.logic";
import { SilanSpaceSeal } from "../../silan/spaces";
import { resolveSilanTopicDisplayTitle } from "../../silan/spaces/silanSpaces.logic";
import { useSilanSpaces } from "../../silan/spaces/silanSpacesQuery";
import { silan } from "../../state/silan";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ScrollArea } from "../ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  filterAndGroupSilanTopics,
  type SilanTopicListEntry,
  type SilanTopicListSource,
} from "./SilanRightPanel.logic";

const busyConversationsAtomFamily = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlySet<SilanConversationId> => {
    const conversations = get(silan.stateAtom(environmentId)).conversations;
    const busy = new Set<SilanConversationId>();
    for (const conversation of conversations) {
      if (get(silan.runBusy(environmentId)(conversation.id))) {
        busy.add(conversation.id);
      }
    }
    return busy;
  }),
);

export function SilanTopicsPopover({
  open: controlledOpen,
  onOpenChange,
  environmentId,
  activeConversationId,
  conversations,
  pinnedIds,
  onTogglePin,
  projectOverrides,
  inferredProjectTitle,
  projectsById,
  hasMore,
  loading,
  error,
  onRetry,
  onLoadMore,
  onSelectTopic,
  onNewTopic,
}: {
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly environmentId: EnvironmentId;
  readonly activeConversationId: SilanConversationId | null;
  readonly conversations: ReadonlyArray<SilanConversation>;
  readonly pinnedIds: ReadonlyArray<string>;
  readonly onTogglePin: (conversationId: SilanConversationId) => void;
  readonly projectOverrides?: ReadonlyMap<string, ProjectId | null> | undefined;
  readonly inferredProjectTitle?: string | null | undefined;
  readonly projectsById?: ReadonlyMap<ProjectId, string> | undefined;
  readonly hasMore: boolean;
  readonly loading: boolean;
  readonly error: boolean;
  readonly onRetry: () => void;
  readonly onLoadMore?: (() => void) | undefined;
  readonly onSelectTopic: (conversationId: SilanConversationId) => void;
  readonly onNewTopic: () => void;
}) {
  const gt = useGT();
  const listboxId = useId();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef<Map<SilanConversationId, HTMLDivElement>>(new Map());
  const state = useAtomValue(silan.stateAtom(environmentId));
  const environmentWorks = useAtomValue(silan.environmentWorksAtom(environmentId));
  const busyConversationIds = useAtomValue(busyConversationsAtomFamily(environmentId));
  const { spacesById } = useSilanSpaces(environmentId);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlightedId, setHighlightedId] = useState<SilanConversationId | null>(null);
  const open = controlledOpen ?? uncontrolledOpen;

  const updateOpen = (nextOpen: boolean) => {
    if (controlledOpen === undefined) {
      setUncontrolledOpen(nextOpen);
    }
    if (!nextOpen) {
      setQuery("");
      setHighlightedId(null);
    }
    onOpenChange?.(nextOpen);
  };

  const worksByConversationId = new Map<SilanConversationId, SilanWork[]>();
  for (const work of environmentWorks) {
    const existing = worksByConversationId.get(work.conversationId);
    if (existing) {
      existing.push(work);
    } else {
      worksByConversationId.set(work.conversationId, [work]);
    }
  }

  const sources: SilanTopicListSource[] = conversations.map((conversation) => {
    const detail = state.details.get(conversation.id);
    const spaceTitle = conversation.spaceId
      ? (spacesById.get(conversation.spaceId)?.title ?? null)
      : null;
    const scopeKey = `${environmentId}:${conversation.id}`;
    const overrideProjectId = projectOverrides?.get(scopeKey);
    const fallbackTitle =
      overrideProjectId !== undefined
        ? overrideProjectId === null
          ? null
          : (projectsById?.get(overrideProjectId) ?? null)
        : conversation.id === activeConversationId
          ? (inferredProjectTitle ?? null)
          : null;
    return {
      conversation,
      projectTitle: spaceTitle ?? fallbackTitle,
      messages: detail?.messages,
      works: worksByConversationId.get(conversation.id),
      runBusy: busyConversationIds.has(conversation.id),
    };
  });

  const grouped = filterAndGroupSilanTopics({
    sources,
    pinnedIds,
    query,
  });
  const flatItems = flattenGroupedSilanTopics(grouped);
  const activeIndex = resolveTopicsPopoverActiveIndex({
    items: flatItems,
    activeId: highlightedId,
  });
  const activeEntry = activeIndex >= 0 ? flatItems[activeIndex] : undefined;
  const activeConversationHighlightId = activeEntry?.conversation.id ?? null;
  const activeOptionDomId =
    activeConversationHighlightId !== null
      ? `${listboxId}-opt-${activeConversationHighlightId}`
      : undefined;
  const loadMoreState = resolveTopicsPopoverLoadMoreState({
    hasMore,
    hasOnLoadMore: Boolean(onLoadMore),
    query,
  });

  const handleSelect = (conversationId: SilanConversationId) => {
    updateOpen(false);
    onSelectTopic(conversationId);
  };

  const handleNew = () => {
    updateOpen(false);
    onNewTopic();
  };

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    const stepped = stepTopicsPopoverIndex(activeIndex, flatItems.length, event.key);
    if (stepped !== null) {
      event.preventDefault();
      const targetEntry = flatItems[stepped];
      if (!targetEntry) return;
      setHighlightedId(targetEntry.conversation.id);
      rowRefs.current.get(targetEntry.conversation.id)?.scrollIntoView?.({ block: "nearest" });
      return;
    }
    if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      if (!activeEntry) return;
      event.preventDefault();
      handleSelect(activeEntry.conversation.id);
    }
  };

  const registerRowRef = (conversationId: SilanConversationId, node: HTMLDivElement | null) => {
    if (node) {
      rowRefs.current.set(conversationId, node);
    } else {
      rowRefs.current.delete(conversationId);
    }
  };

  return (
    <Popover open={open} onOpenChange={updateOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  size="icon-sm"
                  variant={open ? "secondary" : "ghost"}
                  aria-label={gt("Topics")}
                  data-testid="silan-topics-trigger"
                />
              }
            >
              <ClockIcon />
            </PopoverTrigger>
          }
        />
        <TooltipPopup side="bottom">{gt("Topics")}</TooltipPopup>
      </Tooltip>

      <PopoverPopup
        align="end"
        side="bottom"
        sideOffset={8}
        padding="none"
        initialFocus={searchInputRef}
        className="w-[308px] overflow-hidden"
        data-testid="silan-topics-popover"
      >
        <div className="flex items-center gap-1.5 border-b border-border/65 p-2.5">
          <div className="flex h-7.5 min-w-0 flex-1 items-center gap-1.5 rounded-lg bg-silan-mist px-2.5 ring-1 ring-inset ring-border/75">
            <SearchIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              ref={searchInputRef}
              type="search"
              role="combobox"
              aria-expanded={open}
              aria-controls={listboxId}
              aria-activedescendant={activeOptionDomId}
              aria-autocomplete="list"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setHighlightedId(null);
              }}
              onKeyDown={handleSearchKeyDown}
              placeholder={gt("Search topics")}
              aria-label={gt("Search topics")}
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground outline-none"
            />
            {query.length > 0 ? (
              <button
                type="button"
                aria-label={gt("Clear search")}
                onClick={() => {
                  setQuery("");
                  setHighlightedId(null);
                  searchInputRef.current?.focus();
                }}
                className="inline-grid size-4 cursor-pointer place-items-center rounded-sm text-muted-foreground hover:text-foreground"
              >
                <XIcon className="size-3" />
              </button>
            ) : null}
          </div>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={gt("New topic")}
                  onClick={handleNew}
                  className="size-7.5 shrink-0"
                >
                  <SquarePenIcon className="size-3.5" />
                </Button>
              }
            />
            <TooltipPopup side="bottom">{gt("New topic")}</TooltipPopup>
          </Tooltip>
        </div>

        <ScrollArea className="max-h-[min(25rem,calc(100dvh-7rem))]">
          <div
            id={listboxId}
            role="listbox"
            aria-label={gt("Topics")}
            className="flex flex-col gap-2 p-2"
          >
            {error ? (
              <div className="flex flex-col items-center gap-2 py-4 text-center text-xs text-muted-foreground">
                <span>
                  <T>Could not load conversations.</T>
                </span>
                <Button size="xs" variant="outline" onClick={onRetry}>
                  <T>Try again</T>
                </Button>
              </div>
            ) : loading && conversations.length === 0 ? (
              <p role="status" className="px-2.5 py-4 text-xs text-muted-foreground">
                <T>Loading conversations…</T>
              </p>
            ) : (
              <>
                {grouped.pinned.length === 0 && grouped.recent.length === 0 ? (
                  <p className="px-2.5 py-5 text-center text-xs text-muted-foreground">
                    {query.trim().length > 0 ? (
                      <T>No matching topics found.</T>
                    ) : (
                      <T>No conversations yet.</T>
                    )}
                  </p>
                ) : (
                  <>
                    {grouped.pinned.length > 0 ? (
                      <TopicSection
                        heading={gt("Pinned")}
                        entries={grouped.pinned}
                        listboxId={listboxId}
                        activeConversationId={activeConversationId}
                        highlightedConversationId={activeConversationHighlightId}
                        environmentId={environmentId}
                        registerRowRef={registerRowRef}
                        onHighlight={setHighlightedId}
                        onSelect={handleSelect}
                        onTogglePin={onTogglePin}
                      />
                    ) : null}
                    {grouped.recent.length > 0 ? (
                      <TopicSection
                        heading={gt("Recent")}
                        entries={grouped.recent}
                        listboxId={listboxId}
                        activeConversationId={activeConversationId}
                        highlightedConversationId={activeConversationHighlightId}
                        environmentId={environmentId}
                        registerRowRef={registerRowRef}
                        onHighlight={setHighlightedId}
                        onSelect={handleSelect}
                        onTogglePin={onTogglePin}
                      />
                    ) : null}
                  </>
                )}
                {loadMoreState !== "hidden" && onLoadMore ? (
                  <Button size="xs" variant="ghost-muted" className="w-full" onClick={onLoadMore}>
                    {loadMoreState === "searchOlder" ? (
                      <T context="silan topics search load more">Search older topics</T>
                    ) : (
                      <T>More conversations</T>
                    )}
                  </Button>
                ) : null}
              </>
            )}
          </div>
        </ScrollArea>
      </PopoverPopup>
    </Popover>
  );
}

function TopicSection({
  heading,
  entries,
  listboxId,
  activeConversationId,
  highlightedConversationId,
  environmentId,
  registerRowRef,
  onHighlight,
  onSelect,
  onTogglePin,
}: {
  readonly heading: string;
  readonly entries: ReadonlyArray<SilanTopicListEntry>;
  readonly listboxId: string;
  readonly activeConversationId: SilanConversationId | null;
  readonly highlightedConversationId: SilanConversationId | null;
  readonly environmentId: EnvironmentId;
  readonly registerRowRef: (
    conversationId: SilanConversationId,
    node: HTMLDivElement | null,
  ) => void;
  readonly onHighlight: (conversationId: SilanConversationId) => void;
  readonly onSelect: (conversationId: SilanConversationId) => void;
  readonly onTogglePin: (conversationId: SilanConversationId) => void;
}) {
  return (
    <section className="flex flex-col gap-0.5">
      <h3 className="px-2.5 py-1 text-2xs font-medium text-muted-foreground select-none">
        {heading}
      </h3>
      {entries.map((entry) => (
        <TopicRow
          key={entry.conversation.id}
          optionId={`${listboxId}-opt-${entry.conversation.id}`}
          entry={entry}
          environmentId={environmentId}
          selected={entry.conversation.id === activeConversationId}
          highlighted={entry.conversation.id === highlightedConversationId}
          rowRef={(node) => registerRowRef(entry.conversation.id, node)}
          onHighlight={() => onHighlight(entry.conversation.id)}
          onSelect={() => onSelect(entry.conversation.id)}
          onTogglePin={() => onTogglePin(entry.conversation.id)}
        />
      ))}
    </section>
  );
}

function TopicRow({
  optionId,
  entry,
  environmentId,
  selected,
  highlighted,
  rowRef,
  onHighlight,
  onSelect,
  onTogglePin,
}: {
  readonly optionId: string;
  readonly entry: SilanTopicListEntry;
  readonly environmentId: EnvironmentId;
  readonly selected: boolean;
  readonly highlighted: boolean;
  readonly rowRef: (node: HTMLDivElement | null) => void;
  readonly onHighlight: () => void;
  readonly onSelect: () => void;
  readonly onTogglePin: () => void;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const state = useAtomValue(silan.stateAtom(environmentId));
  const runBusy = useAtomValue(silan.runBusy(environmentId)(entry.conversation.id));
  const status = entry.status === "idle" && runBusy ? "work" : entry.status;
  const title = resolveSilanTopicDisplayTitle({
    title: entry.conversation.title,
    messages: state.details.get(entry.conversation.id)?.messages,
    fallback: gt("New topic"),
  });

  return (
    <div
      ref={rowRef}
      data-highlighted={highlighted ? "true" : undefined}
      onMouseEnter={onHighlight}
      className={cn(
        "group/topic-row relative flex items-center gap-1 rounded-lg px-2.5 py-1.5 transition-colors",
        selected
          ? "bg-silan-row-on text-foreground"
          : highlighted
            ? "bg-silan-row text-foreground"
            : "hover:bg-silan-row",
      )}
    >
      <button
        id={optionId}
        type="button"
        role="option"
        aria-selected={selected}
        onClick={onSelect}
        className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring rounded-md"
      >
        <span className="flex w-full min-w-0 items-center justify-between gap-2">
          <span
            className={cn("min-w-0 truncate text-xs", selected ? "font-medium" : "font-normal")}
          >
            {title}
          </span>
          {status === "wait" ? (
            <span
              data-silan-topic-badge="wait"
              className="shrink-0 rounded-full px-1.5 py-px text-3xs font-medium"
            >
              {gt("Needs you")}
            </span>
          ) : status === "work" ? (
            <span data-silan-topic-badge="work" className="shrink-0 text-3xs font-medium">
              {gt("Working", { $context: "silan status label" })}
            </span>
          ) : null}
        </span>
        <span className="flex w-full min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
          {entry.conversation.spaceId && entry.projectTitle ? (
            <SilanSpaceSeal
              space={{ id: entry.conversation.spaceId, title: entry.projectTitle }}
              size="xs"
            />
          ) : null}
          <span className="max-w-36 truncate">{entry.projectTitle ?? gt("Other topics")}</span>
          <span aria-hidden="true">·</span>
          <span data-silan-mono="" className="shrink-0">
            {formatDayAwareTimestamp(entry.conversation.updatedAt, timestampFormat)}
          </span>
          {entry.conversation.forkedFrom ? (
            <>
              <span aria-hidden="true">·</span>
              <span className="shrink-0">
                {gt("Branch", { $context: "silan topics popover forked indicator" })}
              </span>
            </>
          ) : null}
        </span>
      </button>

      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={entry.pinned ? gt("Unpin topic") : gt("Pin topic")}
              onClick={(event) => {
                event.stopPropagation();
                onTogglePin();
              }}
              className={cn(
                "inline-grid size-5 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground transition-opacity duration-(--silan-dur-press,120ms) ease-out motion-reduce:transition-none hover:bg-background hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring outline-none",
                entry.pinned
                  ? "opacity-75 group-hover/topic-row:opacity-100"
                  : "opacity-0 group-hover/topic-row:opacity-100",
              )}
            >
              {entry.pinned ? <PinOffIcon className="size-3" /> : <PinIcon className="size-3" />}
            </button>
          }
        />
        <TooltipPopup side="left">
          {entry.pinned ? gt("Unpin topic") : gt("Pin topic")}
        </TooltipPopup>
      </Tooltip>
    </div>
  );
}
