import { NotesSurfaceContext, NotesThemeContext } from "@t3tools/notes/layer";
import { useState, type ReactNode } from "react";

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
  const theme = useRenderedAppearance();
  const [surface] = useState(() => ({}));
  return (
    <NotesSurfaceContext value={surface}>
      <NotesThemeContext value={theme}>
        <div
          className={className}
          data-silan-notes-surface=""
          data-silan-paper-mode={mode}
          data-notes-editor-viewport={editorViewport ? "" : undefined}
          data-theme={theme}
        >
          {children}
        </div>
      </NotesThemeContext>
    </NotesSurfaceContext>
  );
}
