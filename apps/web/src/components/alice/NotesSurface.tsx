import { NotesSurfaceContext, NotesThemeContext } from "@t3tools/notes/layer";
import { useState, type ReactNode } from "react";

import { useRenderedAppearance } from "~/hooks/useTheme";
import "@t3tools/notes/styles/index.css";

export function NotesSurface({
  children,
  className,
  editorViewport,
}: {
  children: ReactNode;
  className?: string;
  editorViewport?: boolean;
}) {
  const theme = useRenderedAppearance();
  const [surface] = useState(() => ({}));
  return (
    <NotesSurfaceContext value={surface}>
      <NotesThemeContext value={theme}>
        <div
          className={className}
          data-alice-notes-surface=""
          data-notes-editor-viewport={editorViewport ? "" : undefined}
          data-theme={theme}
        >
          {children}
        </div>
      </NotesThemeContext>
    </NotesSurfaceContext>
  );
}
