import { NotesSurfaceContext, NotesThemeContext } from "@t3tools/notes/layer";
import { useGT } from "gt-react";
import { useState, type CSSProperties, type ReactNode } from "react";

import { useRenderedAppearance } from "~/hooks/useTheme";
import "@t3tools/notes/styles/index.css";

export function NotesSurface({
  children,
  className,
  editorViewport,
  mode = "page",
}: {
  children: ReactNode;
  className?: string;
  editorViewport?: boolean;
  mode?: "page" | "panel" | "embedded";
}) {
  const gt = useGT();
  const theme = useRenderedAppearance();
  const [surface] = useState(() => ({}));
  const emptyPlaceholder = gt("Type / for blocks", {
    $context: "silan notes empty paragraph placeholder",
  });
  const titlePlaceholder = gt("Untitled");
  const heading1Placeholder = gt("Heading 1", { $context: "notes block placeholder" });
  const heading2Placeholder = gt("Heading 2", { $context: "notes block placeholder" });
  const heading3Placeholder = gt("Heading 3", { $context: "notes block placeholder" });
  const todoPlaceholder = gt("To-do", { $context: "notes block placeholder" });
  const listPlaceholder = gt("List", { $context: "notes block placeholder" });
  const quotePlaceholder = gt("Quote", { $context: "notes block placeholder" });
  const calloutPlaceholder = gt("Callout", { $context: "notes block placeholder" });
  const codePlaceholder = gt("Code", { $context: "notes block placeholder" });
  const captionPlaceholder = gt("Caption", { $context: "notes block placeholder" });
  const archivedLinkSuffix = gt(" (Archived)", {
    $context: "silan note inline wikilink archived suffix",
  });
  const deletedLinkSuffix = gt(" (Deleted)", {
    $context: "silan note inline wikilink deleted suffix",
  });
  return (
    <NotesSurfaceContext value={surface}>
      <NotesThemeContext value={theme}>
        <div
          className={className}
          data-silan-notes-surface=""
          data-silan-paper-mode={mode}
          data-notes-editor-viewport={editorViewport ? "" : undefined}
          data-theme={theme}
          style={
            {
              "--notes-empty-placeholder": JSON.stringify(emptyPlaceholder),
              "--notes-title-placeholder": JSON.stringify(titlePlaceholder),
              "--notes-heading1-placeholder": JSON.stringify(heading1Placeholder),
              "--notes-heading2-placeholder": JSON.stringify(heading2Placeholder),
              "--notes-heading3-placeholder": JSON.stringify(heading3Placeholder),
              "--notes-todo-placeholder": JSON.stringify(todoPlaceholder),
              "--notes-list-placeholder": JSON.stringify(listPlaceholder),
              "--notes-quote-placeholder": JSON.stringify(quotePlaceholder),
              "--notes-callout-placeholder": JSON.stringify(calloutPlaceholder),
              "--notes-code-placeholder": JSON.stringify(codePlaceholder),
              "--notes-caption-placeholder": JSON.stringify(captionPlaceholder),
              "--silan-wikilink-archived-suffix": JSON.stringify(archivedLinkSuffix),
              "--silan-wikilink-deleted-suffix": JSON.stringify(deletedLinkSuffix),
            } as CSSProperties
          }
        >
          {children}
        </div>
      </NotesThemeContext>
    </NotesSurfaceContext>
  );
}
