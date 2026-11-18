import { NotesThemeContext } from "@t3tools/notes/layer";
import { type ReactNode } from "react";

import { useRenderedAppearance } from "~/hooks/useTheme";
import "@t3tools/notes/styles/index.css";

export function NotesSurface({ children }: { children: ReactNode }) {
  const theme = useRenderedAppearance();
  return (
    <NotesThemeContext value={theme}>
      <div data-alice-notes-surface="" data-theme={theme}>
        {children}
      </div>
    </NotesThemeContext>
  );
}
