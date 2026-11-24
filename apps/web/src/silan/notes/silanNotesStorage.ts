import type { EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "../../hooks/useLocalStorage";

const StringArraySchema = Schema.Array(Schema.String);
const ReviewedMapSchema = Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Number));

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

export function useSilanNotesSidebarPrefs(environmentId: EnvironmentId | null) {
  const scope = environmentId ?? "none";
  const [customCategories, setCustomCategories] = useLocalStorage(
    `t3code:silan-note-categories:v1:${scope}`,
    [],
    StringArraySchema,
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

  const addCustomCategory = (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setCustomCategories((prev) => (prev.includes(trimmed) ? prev : [...prev, trimmed]));
  };

  const renameCustomCategory = (oldName: string, nextName: string) => {
    const trimmed = nextName.trim();
    if (!trimmed || trimmed === oldName) return;
    setCustomCategories((prev) => {
      const replaced = prev.map((item) => (item === oldName ? trimmed : item));
      return [...new Set(replaced)];
    });
  };

  const removeCustomCategory = (name: string) => {
    setCustomCategories((prev) => prev.filter((item) => item !== name));
  };

  return {
    customCategories,
    collapsedSections,
    collapsedPages,
    toggleSectionCollapsed,
    togglePageCollapsed,
    ensurePageExpanded,
    addCustomCategory,
    renameCustomCategory,
    removeCustomCategory,
  };
}
