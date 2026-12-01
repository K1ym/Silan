import { SilanConversationId } from "@t3tools/contracts/silan/domain";
import { describe, expect, it } from "vite-plus/test";
import {
  resolveTopicsPopoverActiveIndex,
  resolveTopicsPopoverLoadMoreState,
  stepTopicsPopoverIndex,
} from "./topicsPopover.logic";

const ITEMS = [
  { conversation: { id: SilanConversationId.make("c-1") } },
  { conversation: { id: SilanConversationId.make("c-2") } },
  { conversation: { id: SilanConversationId.make("c-3") } },
] as const;

describe("topicsPopover.logic", () => {
  it("highlights the first topic by default and preserves a matching active id", () => {
    expect(resolveTopicsPopoverActiveIndex({ items: ITEMS, activeId: null })).toBe(0);
    expect(resolveTopicsPopoverActiveIndex({ items: ITEMS, activeId: "c-2" })).toBe(1);
    expect(resolveTopicsPopoverActiveIndex({ items: ITEMS, activeId: "missing" })).toBe(0);
    expect(resolveTopicsPopoverActiveIndex({ items: [], activeId: null })).toBe(-1);
  });

  it("steps through topics with ArrowDown and ArrowUp, wrapping at the ends", () => {
    expect(stepTopicsPopoverIndex(0, 3, "ArrowDown")).toBe(1);
    expect(stepTopicsPopoverIndex(2, 3, "ArrowDown")).toBe(0);
    expect(stepTopicsPopoverIndex(0, 3, "ArrowUp")).toBe(2);
    expect(stepTopicsPopoverIndex(2, 3, "ArrowUp")).toBe(1);
    expect(stepTopicsPopoverIndex(0, 3, "Enter")).toBeNull();
    expect(stepTopicsPopoverIndex(0, 0, "ArrowDown")).toBeNull();
  });

  it("keeps a search-older-topics load-more action available while a query is active", () => {
    expect(
      resolveTopicsPopoverLoadMoreState({
        hasMore: true,
        hasOnLoadMore: true,
        query: "older query",
      }),
    ).toBe("searchOlder");
    expect(
      resolveTopicsPopoverLoadMoreState({
        hasMore: true,
        hasOnLoadMore: true,
        query: "   ",
      }),
    ).toBe("loadMore");
    expect(
      resolveTopicsPopoverLoadMoreState({
        hasMore: false,
        hasOnLoadMore: true,
        query: "older query",
      }),
    ).toBe("hidden");
  });
});
