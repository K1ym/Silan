import { CircleAlert, Eye, FileText, NotebookPen, Plus, RotateCcw, Trash2 } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { routes } from "@terminus-ai/sdk";
import { DatabasePage } from "../features/database/DatabasePage";
import { SidePeek, usePeekLayout } from "../features/database/SidePeek";
import { DocumentEditor } from "../features/editor/DocumentEditor";
import { linkedPageId } from "../features/editor/mentions";
import { LAND_EVENT, requestLanding } from "../features/editor/landing";
import { linkedParagraphId } from "../hooks/useCopyPageLink";
import { QuickFind } from "../features/quickfind/QuickFind";
import { Sidebar } from "../features/sidebar/Sidebar";
import { TopBar } from "../features/topbar/TopBar";
import { useFold } from "../hooks/useFold";
import { SIDEBAR_RAIL_WIDTH } from "../core/workspace-state";
import { imeComposing } from "../core/keyboard";
import { useUi } from "./ui-context";
import { pageAncestry } from "../core/page-tree";
import { pageName } from "../core/block-tree";
import type { Refusal } from "../platform/workspace-document";
import { useWorkspace } from "./workspace-context";
import { usePage, useWorkspaceState, useWorkspaceStore } from "./workspace-store";
import { usePublishedGrant } from "./usePublishedGrant";
import { useReading } from "./useReading";

/* Sharing, page history and the graph are loaded the first time they are opened. */
const ShareDialog = lazy(() => import("../features/share/ShareDialog").then((module) => ({ default: module.ShareDialog })));
const HistoryWindow = lazy(() => import("../features/history/HistoryWindow").then((module) => ({ default: module.HistoryWindow })));
const GraphView = lazy(() => import("../features/sidebar/GraphView").then((module) => ({ default: module.GraphView })));

/** The open page's editor, redrawn as the page changes — the shell around it
 *  is not. */
function OpenPage({ pageId, readOnly }: { pageId: string; readOnly: boolean }) {
  const page = usePage(pageId);
  if (!page) return null;
  return <DocumentEditor page={page} readOnly={readOnly} contents />;
}

/** A page's id as the address names it. */
const PAGE_ID = /^(page|database)_[0-9a-f]+$/u;

export function App() {
  const {
    document, selectedPageId, loading, error, preferences, createPage, selectPage, setPreference, canEdit, graphOpen, restorePage, deletePage,
  } = useWorkspace();
  const store = useWorkspaceStore();
  usePublishedGrant();
  const { setQuickFindOpen, drawerOpen, setDrawerOpen, sharePageId, closeShare, peekPageId, openPeek, closePeek, toast } = useUi();
  /* A change that was not kept is said: which page, and why. Those that
     come together — a large change refused — are said once. */
  useEffect(() => {
    if (!document) return;
    let held: Refusal[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;
    const say = () => {
      timer = null;
      const [first] = held;
      const page = first?.pageId ? document.state.pages[first.pageId] : undefined;
      const what = held.length > 1 ? `${held.length} changes were` : page ? `A change to “${pageName(page)}” was` : "A change was";
      toast(`${what} not saved: ${first.message}.`, "error");
      held = [];
    };
    const stop = document.onRefusal((refusal) => {
      held.push(refusal);
      timer ??= setTimeout(say, 300);
    });
    return () => {
      stop();
      if (timer) clearTimeout(timer);
    };
  }, [document, toast]);
  const [historyOpen, setHistoryOpen] = useState(false);
  /* Opened once, the window stays mounted, so it can fade out as it closes. */
  const [historyUsed, setHistoryUsed] = useState(false);
  const folded = useFold();
  /* Same sum the Sidebar does. The shell only needs it for the width of the
     first track; what goes IN that track is the Sidebar's business. */
  const railed = folded || preferences.sidebar_collapsed;
  // The drawer over the page is modal: the page under it is out of reach.
  const drawered = railed && drawerOpen;

  /* The side peek is laid out by the shell: docked beside the page when the
     page pane holds both, over it when it does not. */
  const [shell, setShell] = useState<HTMLDivElement | null>(null);
  const peek = usePeekLayout(shell, railed ? SIDEBAR_RAIL_WIDTH : preferences.sidebar_width);
  /* What the shell draws of the workspace — the open page's kind, whether
     the row in the peek is still there, whether sharing still follows the
     page — each read on its own, so typing redraws none of it. */
  const selectedKind = useWorkspaceState((state) => state.pages[selectedPageId]?.kind ?? null);
  /* A page the workspace does not hold of its own — a row, opened by its
     link — is read while it is open, and the peek's the same. */
  const selectedRead = useReading(selectedPageId ? `page:${selectedPageId}` : null, (document) => document.openPage(selectedPageId));
  const peekRead = useReading(peekPageId ? `page:${peekPageId}` : null, (document) => document.openPage(peekPageId!));
  // Its history too, which the checkpoint made on leaving it is made over.
  useReading(selectedPageId ? `history:${selectedPageId}` : null, (document) => document.openHistory(selectedPageId));
  // Opened from the trash, the page is read where it is: the page in the
  // trash, itself or above it, is the one Restore brings back.
  const trashedAt = useWorkspaceState((state) => pageAncestry(state.pages, selectedPageId).find((page) => page.archived)?.id ?? null);
  // Gone, the peek closes.
  const peekOpen = useWorkspaceState((state) => {
    const peeked = peekPageId ? state.pages[peekPageId] : undefined;
    return Boolean(peeked && !peeked.archived);
  });
  const sharePage = usePage(sharePageId);
  /* Sharing follows the page it was opened for — the page, the row open
     beside it, or a page inside either, as a block drawn in it is. */
  const shareFollows = useWorkspaceState((state) => !sharePageId
    || pageAncestry(state.pages, sharePageId).some((page) => page.id === selectedPageId || page.id === peekPageId));

  const closeHistory = useCallback(() => setHistoryOpen(false), []);

  /* Workspace-level shortcuts. ⌘K opens Quick Find, ⌘\ folds the list and
     ⌘⇧N starts a page — the three Notion reaches for without a menu. On a
     window too narrow for the list, ⌘\ can only mean the drawer: the fold is
     already the window's, and toggling the member's preference there would
     change nothing they could see. */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || imeComposing(event)) return;
      const key = event.key.toLowerCase();
      if (key === "k" && !event.shiftKey) {
        // Words selected in a page took it for a link.
        if (event.defaultPrevented) return;
        event.preventDefault();
        setQuickFindOpen(true);
        return;
      }
      if (key === "\\") {
        event.preventDefault();
        if (folded) setDrawerOpen(!drawerOpen);
        else setPreference("sidebar_collapsed", !preferences.sidebar_collapsed);
        return;
      }
      if (key === "n" && event.shiftKey) {
        event.preventDefault();
        createPage(null, "document");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [createPage, drawerOpen, folded, preferences.sidebar_collapsed, setDrawerOpen, setPreference, setQuickFindOpen]);

  /* A page id in the fragment opens that page — the target of every "Copy
     link" in the app. So does a place
     Terminus asks the window to go to, `/?page=<id>` — the address the window
     was opened at (a notification, the desk), or one handed to it while it is
     open (`routes.listen`: an agent's `open`, the desktop). Each is honoured
     once: it is asked again as pages arrive, and must not drag the reader
     back after they navigate away. */
  const openedFromHash = useRef("");
  const wantedPage = useRef<string | null>(new URLSearchParams(window.location.search).get("page"));
  useEffect(() => {
    const openWanted = () => {
      const wanted = wantedPage.current;
      // A page id is opened as it is: a row, which the workspace does not
      // hold, is read as it opens (`openPage`).
      const id = wanted ? linkedPageId(wanted, store.getState().pages) ?? (PAGE_ID.test(wanted) ? wanted : null) : null;
      if (!id) return;
      wantedPage.current = null;
      selectPage(id);
    };
    const openFromHash = () => {
      const link = window.location.hash;
      if (!link || openedFromHash.current === link) return;
      const id = linkedPageId(link, store.getState().pages);
      if (!id) return;
      openedFromHash.current = link;
      // A paragraph's link (`#page:paragraph`) lands on it as the page opens —
      // or at once, when the page is already open.
      const paragraph = linkedParagraphId(link);
      if (paragraph) {
        requestLanding(id, paragraph);
        window.dispatchEvent(new Event(LAND_EVENT));
      }
      selectPage(id);
    };
    const open = () => {
      openWanted();
      openFromHash();
    };
    open();
    const stop = store.subscribe(open);
    window.addEventListener("hashchange", openFromHash);
    const stopRoutes = routes.listen((route) => {
      const place = new URL(route, window.location.origin);
      wantedPage.current = place.searchParams.get("page") ?? (place.hash.length > 1 ? place.hash : null);
      openWanted();
    });
    return () => {
      stop();
      stopRoutes();
      window.removeEventListener("hashchange", openFromHash);
    };
  }, [selectPage, store]);

  /* The address says which page is open — `?page=<id>`, the place a link or
     an agent's `open` brings the window back to — so the desktop can tell an
     agent where the window is (`whats_open`). Replaced, never pushed: it is
     no step of the browser's history. */
  useEffect(() => {
    const here = new URL(window.location.href);
    if (selectedPageId) here.searchParams.set("page", selectedPageId);
    else here.searchParams.delete("page");
    if (here.href !== window.location.href) window.history.replaceState(window.history.state, "", here);
  }, [selectedPageId]);

  /* Going to another page closes what belonged to this one: its history, the
     drawer that led there, and the row open beside it. */
  useEffect(() => {
    closeHistory();
    setDrawerOpen(false);
    closePeek();
  }, [closeHistory, closePeek, selectedPageId, setDrawerOpen]);

  // The graph opened in the page pane takes the page's history with it.
  useEffect(() => {
    if (graphOpen) closeHistory();
  }, [closeHistory, graphOpen]);

  // A row that undo took away, or that went to the trash, closes its peek
  // rather than leaving it open on nothing.
  useEffect(() => {
    if (peekPageId && peekRead && !peekOpen) closePeek();
  }, [closePeek, peekOpen, peekPageId, peekRead]);

  // Leaving the page sharing was opened for closes it.
  useEffect(() => {
    if (!shareFollows) closeShare();
  }, [closeShare, shareFollows]);

  if (loading) {
    return (
      <div className="state-screen state-screen--loading" role="status" aria-label="Opening Notes">
        <span className="state-screen__mark"><NotebookPen size={20} /></span>
        <p>Opening Notes…</p>
      </div>
    );
  }

  if (error) {
    return (
      <main className="state-screen">
        <span className="state-screen__mark state-screen__mark--danger"><CircleAlert size={20} /></span>
        <h1>Notes couldn’t open</h1>
        <p>{error}</p>
        <button type="button" className="btn btn--primary" onClick={() => window.location.reload()}>Try again</button>
      </main>
    );
  }

  return (
    <div
      ref={setShell}
      className={`app-shell ${railed ? "app-shell--railed" : ""} ${peekOpen && peek.docked ? "app-shell--peek" : ""}`}
      style={{ ["--sidebar-w" as string]: `${preferences.sidebar_width}px`, ["--peek-w" as string]: `${peek.width}px` }}
    >
      <Sidebar />
      <div className="app-main" inert={drawered || undefined}>
        <TopBar
          onHistory={() => {
            if (historyOpen) {
              closeHistory();
              return;
            }
            // History is read over the page it belongs to, not the peek.
            closePeek();
            setHistoryOpen(true);
            setHistoryUsed(true);
          }}
        />
        <div className="app-workspace">
          {/* The graph, opened as a page of its own: its dots open beside
              it, in the side peek — or in its place with ⌘/Ctrl. */}
          {graphOpen ? (
            <main className="page-surface page-surface--graph">
              <Suspense fallback={<div className="graph graph--page" aria-busy="true" />}>
                <GraphView
                  variant="page"
                  selectedPageId={selectedPageId || null}
                  onOpenPage={(pageId, full) => (full ? selectPage(pageId) : openPeek(pageId))}
                />
              </Suspense>
            </main>
          ) : (
          <main className="page-surface scroller">
            {trashedAt ? (
              <div className="history-banner trash-banner" role="status">
                <Trash2 size={14} />
                <span>In the trash</span>
                <button type="button" className="btn btn--outline" onClick={() => restorePage(trashedAt, { select: false })}>
                  <RotateCcw size={13} />Restore
                </button>
                {canEdit(trashedAt) ? (
                  <button type="button" className="btn btn--danger" onClick={() => { deletePage(trashedAt); toast("Deleted permanently", "success"); }}>
                    Delete permanently
                  </button>
                ) : null}
              </div>
            ) : selectedKind && !canEdit(selectedPageId) ? (
              <div className="history-banner" role="status">
                <Eye size={14} />
                <span>You can only view this page.</span>
              </div>
            ) : null}

            {selectedKind === "database" ? (
              <DatabasePage readOnly={Boolean(trashedAt)} />
            ) : selectedKind ? (
              <OpenPage key="page" pageId={selectedPageId} readOnly={Boolean(trashedAt) || !canEdit(selectedPageId)} />
            ) : selectedPageId && !selectedRead ? null : (
              <div className="empty-page">
                <FileText size={28} strokeWidth={1.4} />
                <h1>No page open</h1>
                <button type="button" className="btn btn--primary" onClick={() => createPage(null, "document")}>
                  <Plus size={15} />New page
                </button>
              </div>
            )}
          </main>
          )}
        </div>
      </div>

      <SidePeek docked={peek.docked} width={peek.width} pane={peek.pane} inert={drawered} onResize={peek.resize} />
      {historyUsed ? (
        <Suspense fallback={null}>
          <HistoryWindow
            pageId={selectedKind ? selectedPageId : null}
            open={historyOpen}
            onClose={closeHistory}
          />
        </Suspense>
      ) : null}
      {sharePage ? (
        <Suspense fallback={null}>
          <ShareDialog page={sharePage} onClose={closeShare} />
        </Suspense>
      ) : null}
      <QuickFind />
    </div>
  );
}
