import { NotesSurfaceContext, NotesThemeContext } from "@t3tools/notes/layer";
import { useState, type ReactNode } from "react";

import { useRenderedAppearance } from "~/hooks/useTheme";
import "@t3tools/notes/styles/index.css";

export function NotesSurface({ children }: { children: ReactNode }) {
  const theme = useRenderedAppearance();
  const [surface] = useState(() => ({}));
  return (
    <NotesSurfaceContext value={surface}>
      <NotesThemeContext value={theme}>
        <div data-alice-notes-surface="" data-theme={theme}>
          {children}
        </div>
      </NotesThemeContext>
    </NotesSurfaceContext>
  );
}
