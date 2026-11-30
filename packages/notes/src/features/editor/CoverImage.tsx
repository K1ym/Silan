/* oxlint-disable react/exhaustive-effect-dependencies -- A changed file identity drives the cover read. */
import { useEffect } from "react";
import { useWorkspace } from "../../app/workspace-context.tsx";
import { normalizeStoredFile } from "../../core/files.ts";
import type { NotePage, StoredFile } from "../../core/types.ts";
import { homeFile, notShown, showFile } from "./file-store.ts";
import { useFileUrl } from "./MediaBlocks.tsx";
import { pageCover } from "./page-decoration.ts";

/* A cover from the member's computer: a picture stored with its page the way
   an image block's bytes are, drawn wherever the page's cover is — its head,
   a gallery card — and moved with the page when it is shared. */

type Workspace = Pick<ReturnType<typeof useWorkspace>, "document" | "commitWrites">;

/** The picture, filling its box: drawn from this session's bytes when it has
 *  them, else once they are read. Until then the box shows its own fill. */
export function CoverImage({ file, className }: { file: StoredFile; className: string }) {
  const { platform } = useWorkspace();
  const { url } = useFileUrl(file, "page", {
    showFile: (shown, which) => (platform ? showFile(platform.files, shown, which) : notShown()),
  });
  return url ? <img className={className} src={url} alt="" draggable={false} /> : null;
}

/** Puts a page's cover back as stored — its smaller copy made, or its bytes
 *  moved to where the page's readers can reach them — unless the cover has
 *  changed meanwhile. Bookkeeping, so it is not a step of undo. */
export function settleCover(
  workspace: Workspace,
  pageId: string,
  path: string,
  stored: StoredFile,
): void {
  const current = workspace.document?.state.pages[pageId];
  if (!current || normalizeStoredFile(current.cover_image)?.path !== path) return;
  workspace.commitWrites(
    [{ type: "set", path: ["pages", pageId, "cover_image"], value: stored }],
    false,
  );
}

export function useHomedCovers(pages: readonly NotePage[], space: string | undefined): void {
  const workspace = useWorkspace();
  const signature = pages
    .map((page) => {
      const cover = pageCover(page);
      return cover?.kind === "image"
        ? `${page.id}:${cover.file.path}:${cover.file.owner}:${cover.file.space ?? ""}`
        : "";
    })
    .filter(Boolean)
    .join(",");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the browser interaction in sync with the active editor view.
  useEffect(() => {
    const { platform, canEdit } = workspace;
    if (!platform || !signature) return;
    for (const page of pages) {
      const cover = pageCover(page);
      if (cover?.kind !== "image" || !canEdit(page.id)) continue;
      const file = cover.file;
      homeFile(
        platform.files,
        platform.bootstrap.user.id,
        file,
        space,
        `cover ${page.id}`,
        (copy) => settleCover(workspace, page.id, file.path, copy),
      );
    }
    // `signature` and `space` name everything about the covers that decides
    // what is copied.
  }, [signature, space]);
}
