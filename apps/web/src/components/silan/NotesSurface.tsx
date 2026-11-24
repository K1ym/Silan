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
  const emptyPlaceholder = gt("Type / to insert, or start writing…", {
    $context: "silan notes empty paragraph placeholder",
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
            } as CSSProperties
          }
        >
          {children}
        </div>
      </NotesThemeContext>
    </NotesSurfaceContext>
  );
}
