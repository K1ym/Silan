import { useEffect } from "react";
import app from "../../schema";
import { grantOf, sameFiles } from "../core/publish";
import { useWorkspace } from "./workspace-context";
import { useWorkspaceStore } from "./workspace-store";

/** How long the workspace rests before a publication is told what changed. */
const SETTLE_MS = 1500;

const sameList = (left: readonly string[], right: readonly string[]) => left.length === right.length && left.every((id, index) => id === right[index]);

/* A published page's pictures, files, databases and rows come and go, and
   so do the names of the pages it links to: once the workspace settles, its
   publication is told what it now covers, and the page keeps the names
   (spec/notes-publish) — by the member who published it, whose publication
   it is, in whichever of their windows has it open. Worked out only then,
   and read from the store, so a keystroke redraws nothing here. */
export function usePublishedGrant(): void {
  const { document, platform, updatePage } = useWorkspace();
  const me = platform?.bootstrap.user.id;
  const store = useWorkspaceStore();
  useEffect(() => {
    if (!me || !document) return undefined;
    let timer = 0;
    /* What a publication carries — a database's rows, the pages under them —
       is read for as long as it is published, and it is told nothing before
       then: what is not read yet is not taken out of it. */
    const read = new Map<string, { done: boolean; release: (() => void) | null }>();
    const hold = (pageId: string) => {
      if (read.has(pageId)) return false;
      const held: { done: boolean; release: (() => void) | null } = { done: false, release: null };
      read.set(pageId, held);
      void document.loadSubtree(pageId).then((release) => {
        if (read.get(pageId) !== held) return release();
        held.release = release;
        held.done = true;
        settle();
      });
      return true;
    };
    const tell = () => {
      const { pages } = store.getState();
      const published = new Set<string>();
      for (const page of Object.values(pages)) {
        const publication = page.publication;
        if (!publication || publication.owner !== me || page.archived) continue;
        published.add(page.id);
        if (hold(page.id) || !read.get(page.id)?.done) continue;
        const { records, where, files, covers, names } = grantOf(page, pages);
        const grantKept = sameFiles(files, publication.files) && sameList(covers, publication.covers ?? []);
        const namesKept = JSON.stringify(names) === JSON.stringify(publication.names ?? []);
        if (grantKept && namesKept) continue;
        const keep = () => updatePage(page.id, { publication: { ...publication, files, covers, names } });
        if (grantKept) keep();
        else void app.publications.update(publication.id, { records, where, files }).then(keep).catch(() => undefined);
      }
      for (const [pageId, held] of read) {
        if (published.has(pageId)) continue;
        held.release?.();
        read.delete(pageId);
      }
    };
    const settle = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(tell, SETTLE_MS);
    };
    settle();
    const stop = store.subscribe(settle);
    return () => {
      stop();
      window.clearTimeout(timer);
      for (const held of read.values()) held.release?.();
      read.clear();
    };
  }, [document, me, store, updatePage]);
}
