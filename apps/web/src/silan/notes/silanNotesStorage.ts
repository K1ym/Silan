import type { EnvironmentId } from "@t3tools/contracts";
import { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import type { SilanNotesSpaceFilter } from "./silanNotes.logic";

const StringArraySchema = Schema.Array(Schema.String);
const ReviewedMapSchema = Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Number));
const isSpaceId = Schema.is(SilanSpaceId);
const FOCUS_TITLE_EVENT = "silan-notes:focus-title";
let pendingTitleFocusPageId: string | null = null;

export function requestSilanNoteTitleFocus(pageId: string): void {
  pendingTitleFocusPageId = pageId;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(FOCUS_TITLE_EVENT));
  }
}

export function takePendingSilanNoteTitleFocus(pageId: string): boolean {
  if (pendingTitleFocusPageId !== pageId) return false;
  pendingTitleFocusPageId = null;
  return true;
}

export function subscribeSilanNoteTitleFocus(listener: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener(FOCUS_TITLE_EVENT, listener);
  return () => window.removeEventListener(FOCUS_TITLE_EVENT, listener);
}

export type SilanNotesReviewedMap = typeof ReviewedMapSchema.Type;

export function useSilanNotesReviewed(environmentId: EnvironmentId) {
  const key = `t3code:silan-notes-reviewed:v1:${environmentId}`;
  const [reviewed, setReviewed] = useLocalStorage(key, {}, ReviewedMapSchema);

  const markBlocksReviewed = (
    pageId: string,
    entries: ReadonlyArray<{ readonly blockId: string; readonly revision: number }>,
  ) => {
    if (entries.length === 0) return;
    setReviewed((prev) => {
      const currentPage = prev[pageId] ?? {};
      const nextPage: Record<string, number> = { ...currentPage };
      for (const { blockId, revision } of entries) {
        nextPage[blockId] = Math.max(nextPage[blockId] ?? 0, revision);
      }
      return { ...prev, [pageId]: nextPage };
    });
  };

  return { reviewed, markBlocksReviewed };
}

function encodeSpaceFilter(filter: SilanNotesSpaceFilter): string {
  if (filter.kind === "all") return "all";
  if (filter.kind === "other") return "other";
  return `space:${filter.spaceId}`;
}

function decodeSpaceFilter(raw: string): SilanNotesSpaceFilter {
  if (raw === "other") return { kind: "other" };
  if (raw.startsWith("space:")) {
    const candidate = raw.slice("space:".length);
    if (isSpaceId(candidate)) {
      return { kind: "space", spaceId: candidate };
    }
  }
  return { kind: "all" };
}

export function useSilanNotesSidebarPrefs(environmentId: EnvironmentId | null) {
  const scope = environmentId ?? "none";
  const [rawSpaceFilter, setRawSpaceFilter] = useLocalStorage(
    `t3code:silan-note-space-filter:v1:${scope}`,
    "all",
    Schema.String,
  );
  const [collapsedSections, setCollapsedSections] = useLocalStorage(
    `t3code:silan-note-collapsed-sections:v1:${scope}`,
    [],
    StringArraySchema,
  );
  const [collapsedPages, setCollapsedPages] = useLocalStorage(
    `t3code:silan-note-collapsed-pages:v1:${scope}`,
    [],
    StringArraySchema,
  );

  const spaceFilter = decodeSpaceFilter(rawSpaceFilter);
  const setSpaceFilter = (next: SilanNotesSpaceFilter) => {
    setRawSpaceFilter(encodeSpaceFilter(next));
  };

  const toggleSectionCollapsed = (sectionId: string) => {
    setCollapsedSections((prev) =>
      prev.includes(sectionId) ? prev.filter((id) => id !== sectionId) : [...prev, sectionId],
    );
  };

  const togglePageCollapsed = (pageId: string) => {
    setCollapsedPages((prev) =>
      prev.includes(pageId) ? prev.filter((id) => id !== pageId) : [...prev, pageId],
    );
  };

  const ensurePageExpanded = (pageId: string) => {
    setCollapsedPages((prev) =>
      prev.includes(pageId) ? prev.filter((id) => id !== pageId) : prev,
    );
  };

  return {
    spaceFilter,
    setSpaceFilter,
    collapsedSections,
    collapsedPages,
    toggleSectionCollapsed,
    togglePageCollapsed,
    ensurePageExpanded,
  };
}
