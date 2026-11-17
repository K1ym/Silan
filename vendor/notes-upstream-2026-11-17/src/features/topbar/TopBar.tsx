import { Waypoints, X } from "lucide-react";
import { useEffect, useState } from "react";
import { personName } from "../../components/ProfileAvatar";
import { Tooltip } from "../../components/Tooltip";
import { useFold } from "../../hooks/useFold";
import { pageName } from "../../core/block-tree";
import { useActivity, useWorkspace } from "../../app/workspace-context";
import { pageAncestry } from "../../core/page-tree";
import { usePage, useWorkspaceState } from "../../app/workspace-store";
import type { NotePage } from "../../core/types";
import { PageActions } from "./PageActions";
import { PageFaces } from "./PageFaces";

const MAX_CRUMBS = 4;

/** One step of the trail: a page, or a block open as a page of its own. */
interface Crumb {
  id: string;
  icon?: string;
  label: string;
}

/** The trail to a page as it reads — each step's name and icon — so the bar
 *  is redrawn when one of those changes, not with every keystroke. */
function trailTo(pages: Record<string, NotePage>, pageId: string): Crumb[] {
  return pageAncestry(pages, pageId).map((page) => ({ id: page.id, ...(page.icon ? { icon: page.icon } : {}), label: pageName(page) }));
}
const sameTrail = (left: readonly Crumb[], right: readonly Crumb[]) => left.length === right.length
  && left.every((crumb, index) => crumb.id === right[index].id && crumb.icon === right[index].icon && crumb.label === right[index].label);

/** The open page's own actions, redrawn as the page changes — the bar is not. */
function OpenPageActions({ pageId, compact, onHistory }: { pageId: string; compact: boolean; onHistory(): void }) {
  const page = usePage(pageId);
  return page ? <PageActions page={page} compact={compact} onHistory={onHistory} widthOption moveShortcut /> : null;
}

/* The page's own bar. Three things live here and only three: where you are
   (the trail), who else is here (faces), and the one verb that involves other
   people (Share). Everything else a page can do is one press further, in the
   ··· menu — a 38px bar in a 640px window cannot hold six controls and still
   leave the trail room to say where you are. The star stays out because it is
   a STATE as much as a verb: a filled star tells you something before you
   press it, and the rail shows the pages it collects. */
export function TopBar({ onHistory }: { onHistory(): void }) {
  const { document, platform, selectedPageId, selectPage, rosters, spaceOf, graphOpen, closeGraph } = useWorkspace();
  const { presence, saveStatus } = useActivity();
  /* While a large change is on its way — a database deleted, a long paste —
     how much of it is left, looked at twice a second. */
  const [pending, setPending] = useState(0);
  useEffect(() => {
    if (saveStatus === "saved" || !document) return;
    const look = () => setPending(document.pending);
    look();
    const timer = setInterval(look, 500);
    return () => clearInterval(timer);
  }, [document, saveStatus]);
  const folded = useFold();

  /* The trail: the page and every page it sits in, a sub-page a step past
     its parent. */
  const trail = useWorkspaceState((state) => trailTo(state.pages, selectedPageId), sameTrail);
  // The graph open in the page pane is where you are: no page's trail, faces or actions.
  const opened = trail.length > 0 && !graphOpen;
  /* A narrow window keeps the page and its parent: "where am I" is answered by
     the last two names, and a trail that truncates every crumb to "Pro…"
     answers nothing. */
  const limit = folded ? 2 : MAX_CRUMBS;
  const crumbs = trail.length > limit
    ? [trail[0], null, ...trail.slice(-(limit - 1))]
    : trail;

  /* Who else is on this page: present in its space, and still a member there.
     Someone just removed goes at once, whatever their presence last said;
     until the roster has been read, presence is taken at its word. */
  const roster = opened ? rosters[spaceOf(selectedPageId) ?? ""]?.members : undefined;
  const here = presence.filter(
    (item) => item.online
      && opened
      && item.state?.pageId === selectedPageId
      && item.userId !== platform?.bootstrap.user.id
      && (!roster || roster.some((member) => member.id === item.userId)),
  );
  const memberOf = (userId: string) => Object.values(rosters).flatMap((space) => space.members).find((member) => member.id === userId);
  // Until the roster has been read, all presence gives is an id: no name.
  const nameOf = (userId: string) => {
    const member = memberOf(userId);
    return member ? personName(member) : "Someone";
  };

  /* Saving is a state, not news. At rest nothing is shown; while a write is
     on its way a dot breathes; it holds amber while there is no connection
     to send it on, and red once Terminus refused a change for good. It never
     rests while something is not saved. Words would take a third of this
     bar on a narrow window for something that is true almost all of the
     time. */
  const saveLabel = saveStatus === "offline"
    ? "Not saved yet — you’re offline. Keep this window open: it saves once you’re back online."
    : saveStatus === "refused"
      ? "Some changes could not be saved and were undone. Everything else is saved."
      : pending > 1 ? `Saving ${pending.toLocaleString()} changes…` : "Saving…";

  return (
    <header className="topbar">
      <nav className="topbar__crumbs" aria-label="Breadcrumb">
        {graphOpen ? (
          <span className="crumb__slot">
            <span className="crumb is-current" aria-current="page">
              <span className="crumb__icon" aria-hidden="true"><Waypoints size={14} /></span>
              <span className="crumb__label">Graph</span>
            </span>
          </span>
        ) : crumbs.map((crumb, index) => (
          <span key={crumb?.id ?? `gap-${index}`} className="crumb__slot">
            {index ? <span className="crumb__sep" aria-hidden="true">/</span> : null}
            {crumb ? (
              <button
                type="button"
                className={`crumb ${index === crumbs.length - 1 ? "is-current" : ""}`}
                aria-current={index === crumbs.length - 1 ? "page" : undefined}
                onClick={() => selectPage(crumb.id)}
              >
                {crumb.icon ? <span className="crumb__icon" aria-hidden="true">{crumb.icon}</span> : null}
                <span className="crumb__label">{crumb.label}</span>
              </button>
            ) : <span className="crumb__sep">…</span>}
          </span>
        ))}
      </nav>

      <div className="topbar__actions">
        <Tooltip label={saveLabel}>
          {/* The words are the live region's own, so they are read as they
              change; at rest there is nothing to say. */}
          <span
            className={`save-state save-state--${saveStatus}`}
            role="status"
            tabIndex={saveStatus === "saved" ? -1 : 0}
          >
            <span className="visually-hidden">{saveStatus === "saved" ? "" : saveLabel}</span>
          </span>
        </Tooltip>

        <PageFaces
          faces={here.map((item) => ({
            userId: item.userId,
            name: nameOf(item.userId),
            avatarUrl: memberOf(item.userId)?.avatarUrl,
            editing: Boolean(item.state?.selection),
          }))}
        />

        {opened ? <OpenPageActions pageId={selectedPageId} compact={folded} onHistory={onHistory} /> : null}
        {graphOpen ? (
          <Tooltip label="Close graph">
            <button type="button" className="icon-btn" aria-label="Close graph" onClick={closeGraph}>
              <X size={16} />
            </button>
          </Tooltip>
        ) : null}
      </div>
    </header>
  );
}
