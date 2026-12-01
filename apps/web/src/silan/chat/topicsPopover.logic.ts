import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import type { SilanTopicListEntry } from "../../components/silan/SilanRightPanel.logic";

type TopicsPopoverLoadMoreState = "hidden" | "loadMore" | "searchOlder";

export function flattenGroupedSilanTopics(grouped: {
  readonly pinned: ReadonlyArray<SilanTopicListEntry>;
  readonly recent: ReadonlyArray<SilanTopicListEntry>;
}): ReadonlyArray<SilanTopicListEntry> {
  return [...grouped.pinned, ...grouped.recent];
}

export function resolveTopicsPopoverActiveIndex(input: {
  readonly items: ReadonlyArray<{ readonly conversation: { readonly id: SilanConversationId } }>;
  readonly activeId: string | null;
}): number {
  if (input.items.length === 0) return -1;
  if (input.activeId !== null) {
    const matched = input.items.findIndex((item) => item.conversation.id === input.activeId);
    if (matched >= 0) return matched;
  }
  return 0;
}

export function stepTopicsPopoverIndex(
  currentIndex: number,
  count: number,
  key: string,
): number | null {
  if (count <= 0) return null;
  if (key === "ArrowDown") {
    return currentIndex < 0 ? 0 : (currentIndex + 1) % count;
  }
  if (key === "ArrowUp") {
    return currentIndex < 0 ? count - 1 : (currentIndex - 1 + count) % count;
  }
  return null;
}

export function resolveTopicsPopoverLoadMoreState(input: {
  readonly hasMore: boolean;
  readonly hasOnLoadMore: boolean;
  readonly query: string;
}): TopicsPopoverLoadMoreState {
  if (!input.hasMore || !input.hasOnLoadMore) {
    return "hidden";
  }
  return input.query.trim().length > 0 ? "searchOlder" : "loadMore";
}
