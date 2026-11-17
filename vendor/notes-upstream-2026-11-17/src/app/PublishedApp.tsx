import { ArrowLeft } from "lucide-react";
import { useEffect, useState } from "react";
import type { OpenPublication } from "@terminus-ai/sdk";
import app from "../../schema";
import { pageName } from "../core/block-tree";
import { DatabaseSheet } from "../features/database/DatabasePage";
import { PageProperties } from "../features/database/SidePeek";
import { DocumentEditor } from "../features/editor/DocumentEditor";
import { UiProvider, useUi } from "./ui-context";
import { useWorkspace, WorkspaceProvider } from "./workspace-context";
import { usePage, useWorkspaceState } from "./workspace-store";

type Shown = { kind: "opening" } | { kind: "none" } | { kind: "page"; open: OpenPublication };

/* A published page, for whoever holds its link (spec/notes-publish): the
   app's own page at `/@<handle>/<name>`, which keeps the page live through
   its publication — its record, its paragraphs and its pictures — and draws
   it as Notes draws a page, with nothing of the workspace around it: read
   only, or edited where the publication lets its visitor edit. Nobody needs
   to be signed in, and nothing is kept in the browser. */
export function PublishedApp() {
  const [shown, setShown] = useState<Shown>({ kind: "opening" });
  useEffect(() => {
    let active = true;
    void app.publication.open()
      .then((open) => {
        if (active) setShown(open ? { kind: "page", open } : { kind: "none" });
      })
      .catch(() => {
        if (active) setShown({ kind: "none" });
      });
    return () => {
      active = false;
    };
  }, []);
  if (shown.kind === "opening") return null;
  if (shown.kind === "none") return <Nothing />;
  return (
    <WorkspaceProvider published={shown.open}>
      <UiProvider>
        <PublishedPage readOnly={shown.open.access !== "write"} />
      </UiProvider>
    </WorkspaceProvider>
  );
}

/* The published page — the one page whose parent it does not carry — or a
   row of a database it holds, opened in its place as a site opens one: its
   properties above its page, and a way back. */
function PublishedPage({ readOnly }: { readOnly: boolean }) {
  const { selectedPageId, selectPage, loading, error } = useWorkspace();
  const { peekPageId, closePeek } = useUi();
  const rootId = useWorkspaceState((state) => Object.values(state.pages).find((page) => !page.parent_id)?.id ?? "");
  const root = usePage(rootId);
  const peeked = usePage(peekPageId);
  const page = usePage(peeked && !peeked.archived ? peeked.id : selectedPageId);
  if (loading) return null;
  if (error || !page) return <Nothing />;
  return (
    <main className="published">
      {page.id !== rootId && root ? (
        <button type="button" className="btn published__back" onClick={() => { closePeek(); selectPage(rootId); }}>
          <ArrowLeft size={14} />{pageName(root)}
        </button>
      ) : null}
      {/* A database is its views, never a page's words. */}
      {page.kind === "database"
        ? <DatabaseSheet key={page.id} database={page} />
        : <DocumentEditor key={page.id} page={page} readOnly={readOnly} properties={<PageProperties page={page} />} contents />}
    </main>
  );
}

function Nothing() {
  return <main className="published published--none">Nothing is published at this link.</main>;
}
