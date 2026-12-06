import type { NotePage, WorkspaceState } from "@t3tools/notes/core/types";
import { exportMarkdown } from "@t3tools/notes/model/operations";

export function exportSilanNoteMarkdown(input: {
  readonly state: WorkspaceState;
  readonly page: NotePage;
  readonly authorId: string;
}): string {
  const md = exportMarkdown(
    {
      state: {
        ...input.state,
        pages: { ...input.state.pages, [input.page.id]: input.page },
      },
      selectedPageId: input.page.id,
      author: { id: input.authorId, name: input.authorId },
      canEdit: () => false,
      commit: () => undefined,
    },
    { page_id: input.page.id },
  );
  return md.markdown;
}
