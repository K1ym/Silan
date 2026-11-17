import {
  ArrowUpNarrowWide,
  ChevronRight,
  ChevronsDownUp,
  CircleArrowDown,
  Copy,
  FileText,
  Files,
  Globe,
  Link,
  MoreHorizontal,
  PanelLeft,
  Plus,
  Search,
  Settings,
  SquarePen,
  Star,
  Table2,
  Trash2,
  UserPlus,
  Users,
  Waypoints,
} from "lucide-react";
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { MenuDivider, MenuItem, MenuList } from "../../components/Menu";
import { Popover } from "../../components/Popover";
import { personName, ProfileAvatar } from "../../components/ProfileAvatar";
import { Tooltip } from "../../components/Tooltip";
import { imeComposing, seamKey } from "../../core/keyboard";
import { rectOf, type AnchorRect } from "../../hooks/useAnchoredPosition";
import { useFold } from "../../hooks/useFold";
import { useRovingFocus } from "../../hooks/useRovingFocus";
import { useOpener, useReturnFocus } from "../../hooks/useReturnFocus";
import { SIDEBAR_SORTS, SIDEBAR_VIEWS } from "../../../schema";
import { SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH } from "../../core/workspace-state";
import type { NotePage, PageKind, SidebarSort, SidebarView, SpaceMember } from "../../core/types";
import { useWorkspace } from "../../app/workspace-context";
import { useUi } from "../../app/ui-context";
import { pageName } from "../../core/block-tree";
import { pageAncestry } from "../../core/page-tree";
import { loadPageFonts } from "../../platform/fonts";
import { buildTree, sameListing, SORT_LABELS, type PageTree } from "./tree";
import { useWorkspaceState } from "../../app/workspace-store";
import { useCopyPageLink } from "../../hooks/useCopyPageLink";
import { capitalized } from "../../core/title";
import { pageGlyph } from "../editor/block-registry";
import { AccountWindow } from "./AccountWindow";
import { SettingsWindow } from "./SettingsWindow";
import { TrashMenu } from "./TrashMenu";
import { reorderedRows } from "../database/database-model";
import type { WorkspaceMutation } from "../../platform/workspace-document";

/* The graph is loaded the first time it is looked at. */
const GraphView = lazy(() => import("./GraphView").then((module) => ({ default: module.GraphView })));

/* Which pages are open is the member's, as in Obsidian (`sidebar_expanded`):
   the most recently opened of them, so the record stays small. */
const EXPANDED_KEPT = 1000;
/** How many pages under one page the list draws at a time. */
const TREE_STEP = 50;

const VIEW_ICONS: Record<SidebarView, typeof Files> = { files: Files, favorites: Star, shared: Users, graph: Waypoints };

const SORTS: readonly SidebarSort[] = SIDEBAR_SORTS;

/** The faces of the people a page is shared with, as a small stack: at most
 *  three, and a count for the rest. */
function People({ members, me }: { members: SpaceMember[]; me?: string }) {
  const others = members.filter((member) => member.id !== me);
  const shown = (others.length ? others : members).slice(0, 3);
  const rest = (others.length ? others : members).length - shown.length;
  const names = members.map(personName).join(", ");
  return (
    <span className="tree-row__people avatar-stack" role="img" aria-label={`Shared with ${names}`} title={`Shared with ${names}`}>
      {shown.map((member) => (
        <ProfileAvatar key={member.id} src={member.avatarUrl} name={personName(member)} size={16} />
      ))}
      {rest > 0 ? <span className="tree-row__more">+{rest}</span> : null}
    </span>
  );
}

/** Where something dragged in the list lands: on a page — or, `place`
 *  said, just before or after it, beside it — or, null, the top level. */
type TreeTarget = { pageId: string; place?: "before" | "after" } | null;

/** Where on a row the pointer drops: its top or bottom edge puts what is
 *  dropped beside it, as Notion's list does; its middle, inside it. */
function placeOnRow(row: HTMLElement, y: number): "before" | "after" | undefined {
  const box = row.getBoundingClientRect();
  const edge = Math.min(8, box.height / 4);
  return y < box.top + edge ? "before" : y > box.bottom - edge ? "after" : undefined;
}

const PAGE_DRAG = "text/x-notes-page";

/** What a row asks of the list. One stable object for the list's whole
 *  life, so a row is drawn again only when its own page (or how it is shown)
 *  changes. */
interface TreeActions {
  select(pageId: string): void;
  toggle(id: string): void;
  openMenu(pageId: string, anchor: AnchorRect): void;
  rename(id: string): void;
  finishRename(pageId: string, name: string | null): void;
  createInside(pageId: string): void;
  dragOver(target: TreeTarget, event: DragEvent<HTMLElement>): boolean;
  drop(target: TreeTarget, event: DragEvent<HTMLElement>): void;
}

const TreeRow = memo(function TreeRow({
  page,
  depth,
  branch,
  open,
  selected,
  renaming,
  menuOpen,
  editable,
  movable,
  people,
  me,
  site,
  actions,
}: {
  page: NotePage;
  depth: number;
  /** Shows the disclosure arrow: it has pages or blocks inside. */
  branch: boolean;
  open: boolean;
  selected: boolean;
  renaming: boolean;
  menuOpen: boolean;
  editable: boolean;
  movable: boolean;
  /** Who the page is shared with — given for the page that is shared, not
   *  for the pages inside it, which are shared with it. */
  people?: SpaceMember[];
  me?: string;
  /** Its published link, when it is on the web: a globe at rest, and View
   *  site among its actions. */
  site?: string;
  actions: TreeActions;
}) {
  const [dropping, setDropping] = useState<"inside" | "before" | "after" | null>(null);
  const label = pageName(page);
  return (
    <div
      className={[
        "tree-row",
        selected ? "is-selected" : "",
        dropping === "inside" ? "is-drop-target" : dropping ? `is-drop-${dropping}` : "",
        menuOpen ? "is-menu-open" : "",
        site ? "has-site" : "",
      ].filter(Boolean).join(" ")}
      style={{ "--depth": depth } as CSSProperties}
      data-page-id={page.id}
      draggable={movable && !renaming}
      onDragStart={(event) => {
        event.dataTransfer.setData(PAGE_DRAG, page.id);
        event.dataTransfer.effectAllowed = "move";
      }}
      onDragOver={(event) => {
        event.stopPropagation();
        const place = placeOnRow(event.currentTarget, event.clientY);
        setDropping(actions.dragOver({ pageId: page.id, place }, event) ? place ?? "inside" : null);
      }}
      onDragLeave={() => setDropping(null)}
      onDrop={(event) => {
        event.stopPropagation();
        setDropping(null);
        actions.drop({ pageId: page.id, place: placeOnRow(event.currentTarget, event.clientY) }, event);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        actions.openMenu(page.id, rectOf(event.currentTarget));
      }}
    >
      {/* Its mark, as in the page: its icon at rest, and — when it holds
          anything — the arrow that opens it under the pointer. No column is
          spent on an arrow, so each level is one step in. */}
      <button
        type="button"
        className={`tree-row__mark ${branch ? "is-branch" : ""} ${open ? "is-open" : ""}`}
        aria-label={branch ? (open ? `Collapse ${label}` : `Expand ${label}`) : `Open ${label}`}
        aria-expanded={branch ? open : undefined}
        onClick={(event) => {
          event.stopPropagation();
          if (branch) actions.toggle(page.id);
          else actions.select(page.id);
        }}
      >
        <span className="tree-row__glyph" aria-hidden="true">{pageGlyph(page, 16)}</span>
        {branch ? <ChevronRight className="tree-row__arrow" size={12} aria-hidden="true" /> : null}
      </button>

      {renaming ? (
        <input
          className="tree-row__rename"
          autoFocus
          defaultValue={page.title}
          aria-label="Rename page"
          onBlur={(event) => actions.finishRename(page.id, event.target.value)}
          onKeyDown={(event) => {
            if (imeComposing(event)) return;
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") actions.finishRename(page.id, null);
          }}
        />
      ) : (
        <button
          type="button"
          className="tree-row__main"
          aria-current={selected ? "page" : undefined}
          onClick={() => actions.select(page.id)}
          onDoubleClick={() => { if (editable) actions.rename(page.id); }}
        >
          <span className="tree-row__label">{label}</span>
        </button>
      )}

      {site ? <Globe className="tree-row__site" size={12} aria-label="Published" /> : null}
      {people?.length ? <People members={people} me={me} /> : null}

      <span className="tree-row__actions">
        {site ? (
          <Tooltip label="View site">
            <a className="icon-btn" href={site} target="_blank" rel="noreferrer" aria-label={`View ${label} on the web`}>
              <Globe size={14} />
            </a>
          </Tooltip>
        ) : null}
        <button
          type="button"
          className="icon-btn"
          aria-label={`Actions for ${label}`}
          onClick={(event) => actions.openMenu(page.id, rectOf(event.currentTarget))}
        >
          <MoreHorizontal size={14} />
        </button>
        {editable ? (
          <Tooltip label={page.kind === "database" ? "Add a row" : "Add a page inside"}>
            <button type="button" className="icon-btn" aria-label={`New page inside ${label}`} onClick={() => actions.createInside(page.id)}>
              <Plus size={14} />
            </button>
          </Tooltip>
        ) : null}
      </span>
    </div>
  );
});

/** The widest the list may be in this window: the page it opens keeps
 *  280px. */
function sidebarCeiling(): number {
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, window.innerWidth - 280));
}

export function Sidebar() {
  const {
    platform,
    document,
    preferences,
    selectedPageId,
    spaces,
    rosters,
    archivePage,
    createPage,
    duplicatePage,
    movePage,
    selectPage,
    setPreference,
    updatePage,
    canEdit,
    canMovePage,
    canTrashPage,
    commitWrites,
    isFavorite,
    toggleFavorite,
    openGraph,
  } = useWorkspace();
  const { drawerOpen, setDrawerOpen, setQuickFindOpen, requestShare, toast } = useUi();
  const folded = useFold();

  const asideRef = useRef<HTMLElement | null>(null);
  const accountRef = useRef<HTMLButtonElement | null>(null);
  const settingsRef = useRef<HTMLButtonElement | null>(null);
  const trashRef = useRef<HTMLButtonElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const viewTabs = useRovingFocus<HTMLDivElement>({ items: "[role=tab]", activate: true });
  const fileTools = useRovingFocus<HTMLDivElement>();
  const panelId = useId();

  const [rowMenu, setRowMenu] = useState<{ pageId: string; anchor: AnchorRect } | null>(null);
  const [newMenu, setNewMenu] = useState<AnchorRect | null>(null);
  const [sortMenu, setSortMenu] = useState<AnchorRect | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // A newer version of Notes, waiting for the member's Update, which
  // Terminus's own sheet takes. Where Terminus shows none, the button goes.
  const update = platform?.bootstrap.update ?? null;
  const updateLabel = update?.version ? `Update to ${update.version}` : "Update Notes";
  const [updateRefused, setUpdateRefused] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [resizing, setResizing] = useState(false);
  const expanded = useMemo<ReadonlySet<string>>(() => new Set(preferences.sidebar_expanded), [preferences.sidebar_expanded]);
  const [rootDrop, setRootDrop] = useState(false);

  const me = platform?.bootstrap.user.id;
  /* The pages as the list shows them: a new state of the workspace is taken
     only when the list would look different (`sameListing`) — typing in a
     page redraws the list only when it renames the page. Anything written
     from here names the fields it changes, so an older copy of a page here
     never puts back what was written since. */
  const sort = preferences.sidebar_sort;
  const pages = useWorkspaceState((state) => state.pages, (left, right) => sameListing(left, right, sort));
  /* A database's rows are not the workspace's own: an expanded database
     reads the rows the list shows under it, those with anything in them. */
  const expandedDatabases = useMemo(
    () => [...expanded].filter((id) => pages[id]?.kind === "database").sort().join(","),
    [expanded, pages],
  );
  // Its Chinese names in Serif need Serif's Chinese family, as a page does.
  useEffect(() => loadPageFonts(preferences.font, false), [preferences.font]);
  useEffect(() => {
    if (!document || !expandedDatabases) return undefined;
    const readings = expandedDatabases.split(",").map((id) => document.openListedRows(id));
    return () => readings.forEach((reading) => reading.release());
  }, [document, expandedDatabases]);
  const view = preferences.sidebar_view;
  const tree = useMemo(() => buildTree(pages, preferences.sidebar_sort), [pages, preferences.sidebar_sort]);
  const favorites = useMemo(
    () => preferences.favorites.flatMap((id): NotePage[] => (pages[id] && !pages[id].archived ? [pages[id]] : [])),
    [pages, preferences.favorites],
  );
  /* A page shared with others is a root of its own space; whose it is comes
     from the member's role there. */
  const ownedByMe = useCallback((page: NotePage) => {
    const spaceId = page.share_space_id;
    if (!spaceId) return true;
    const role = spaces[spaceId]?.role;
    if (role) return role === "owner";
    const owner = rosters[spaceId]?.members.find((member) => member.role === "owner");
    return owner ? owner.id === me : true;
  }, [me, rosters, spaces]);
  const sharedRoots = useMemo(
    () => tree.roots.concat([...tree.children.values()].flat()).filter((page) => Boolean(page.share_space_id)),
    [tree],
  );
  const sharedWithMe = sharedRoots.filter((page) => !ownedByMe(page));
  const sharedByMe = sharedRoots.filter((page) => ownedByMe(page));
  /* The pages on the web: open to anyone holding their links, which is
     wider than any share — wherever in the tree they sit. */
  const published = useMemo(
    () => tree.roots.concat([...tree.children.values()].flat()).filter((page) => Boolean(page.publication)),
    [tree],
  );
  /* The link mark says something links to a page from outside where it
     lives — by the one rule, a block's too. */
  const userName = platform?.bootstrap.user.displayName ?? "Notes";

  const railed = folded || preferences.sidebar_collapsed;
  const drawered = railed && drawerOpen;

  useEffect(() => {
    if (!folded && drawerOpen) setDrawerOpen(false);
  }, [drawerOpen, folded, setDrawerOpen]);

  useEffect(() => {
    if (!drawered) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !imeComposing(event)) setDrawerOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawered, setDrawerOpen]);

  /* The drawer is modal: the page beside it is inert (App), the keyboard
     moves in — to the page being read — and goes back to the rail's button
     when it closes. */
  const drawerOpener = useOpener(drawered);
  useReturnFocus(drawered, asideRef, drawerOpener, true);
  useEffect(() => {
    const aside = asideRef.current;
    if (!drawered || !aside || aside.contains(globalThis.document.activeElement)) return;
    const start = aside.querySelector<HTMLElement>("[aria-current='page']")
      ?? aside.querySelector<HTMLElement>("button:not(:disabled), input, [href], [tabindex]:not([tabindex='-1'])");
    start?.focus();
  }, [drawered]);

  const afterNavigate = useCallback(() => setDrawerOpen(false), [setDrawerOpen]);

  /* Each update reads the list as the document holds it this moment, so two
     in a row (a page made, then its parent opened) both land. */
  const updateExpanded = useCallback((update: (current: ReadonlySet<string>) => ReadonlySet<string>) => {
    const current = new Set(document?.state.preferences.sidebar_expanded);
    const next = update(current);
    if (next !== current) setPreference("sidebar_expanded", [...next].slice(-EXPANDED_KEPT));
  }, [document, setPreference]);

  /* The page being read is always in view in the tree: the pages above it
     open, as Obsidian reveals the active file. */
  useEffect(() => {
    if (!selectedPageId) return;
    const above = pageAncestry(pages, selectedPageId).slice(0, -1).map((page) => page.id);
    if (!above.length) return;
    updateExpanded((current) => (above.every((id) => current.has(id)) ? current : new Set([...current, ...above])));
  }, [pages, selectedPageId, updateExpanded]);

  useLayoutEffect(() => {
    if (!selectedPageId) return;
    scrollRef.current?.querySelector(`[data-page-id="${CSS.escape(selectedPageId)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selectedPageId, view]);

  /* Dragging the seam writes straight to the DOM variable and only commits the
     preference on release, so a resize never round-trips through the operation
     log frame by frame. The upper bound protects the OTHER pane: a list you
     can drag over the page it exists to open is not a split. */
  const onResizeStart = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const aside = asideRef.current;
    const shell = aside?.closest<HTMLElement>(".app-shell");
    if (!aside || !shell) return;
    const startX = event.clientX;
    const startWidth = aside.getBoundingClientRect().width;
    const ceiling = sidebarCeiling();
    let width = startWidth;
    setResizing(true);
    shell.classList.add("is-resizing");
    const onMove = (move: PointerEvent) => {
      width = Math.min(ceiling, Math.max(SIDEBAR_MIN_WIDTH, startWidth + move.clientX - startX));
      shell.style.setProperty("--sidebar-w", `${width}px`);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      shell.classList.remove("is-resizing");
      setResizing(false);
      setPreference("sidebar_width", Math.round(width));
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, [setPreference]);

  const menuPage = rowMenu ? pages[rowMenu.pageId] : null;

  const copyPageLink = useCopyPageLink();

  /* Sharing is the point of this page, so it is created and handed straight to
     the Share dialog. */
  const createShared = () => {
    const id = createPage(null, "document");
    if (!id) return;
    requestShare(id);
    afterNavigate();
  };

  const createIn = (parentId: string | null, kind: PageKind) => {
    createPage(parentId, kind, { block: true });
    setNewMenu(null);
    if (parentId) updateExpanded((current) => new Set([...current, parentId]));
    afterNavigate();
  };

  const showList = () => {
    if (folded) setDrawerOpen(!drawerOpen);
    else setPreference("sidebar_collapsed", false);
  };

  /* Only someone with Full access carries a page out of a shared tree: for
     everyone else in the space it is gone. A page that is itself shared stays
     where it is shared, and a view-only page stays put. */

  /** Opens a target in the list — a page, or a block — so what was dropped
   *  there can be seen. */
  const reveal = (target: TreeTarget) => {
    if (target) updateExpanded((current) => new Set([...current, target.pageId]));
  };

  /* The row actions, one object for the list's whole life (see TreeActions),
     each reaching the list as it is now through a ref. */
  const handlers = useRef<TreeActions | null>(null);
  useLayoutEffect(() => {
    handlers.current = {
      select: (pageId) => {
        selectPage(pageId);
        afterNavigate();
      },
      toggle: (id) => updateExpanded((current) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      }),
      openMenu: (pageId, anchor) => setRowMenu({ pageId, anchor }),
      rename: (id) => setRenaming(id),
      finishRename: (pageId, name) => {
        const page = pages[pageId];
        if (page && name !== null && name !== page.title) updatePage(pageId, { title: name });
        setRenaming(null);
      },
      createInside: (pageId) => {
        createPage(pageId, "document", { block: true });
        updateExpanded((current) => new Set([...current, pageId]));
        afterNavigate();
      },
      dragOver: (target, event) => {
        if (!event.dataTransfer.types.includes(PAGE_DRAG)) return false;
        // What is dragged is not readable until the drop; the move rule is
        // asked then. Here the target only has to be able to hold it — beside
        // a page, the page holding that one.
        const page = target ? pages[target.pageId] : null;
        if (target?.place) {
          const parent = page?.parent_id ? pages[page.parent_id] : null;
          if (parent && !canEdit(parent.id)) return false;
        } else if (page && (page.kind === "database" || !canEdit(page.id))) return false;
        event.preventDefault();
        return true;
      },
      drop: (target, event) => {
        event.preventDefault();
        const draggedId = event.dataTransfer.getData(PAGE_DRAG);
        if (!draggedId) return;
        // Beside a page, it goes into the page holding that one.
        const beside = target?.place ? pages[target.pageId] : undefined;
        const targetId = beside ? beside.parent_id ?? null : target?.pageId ?? null;
        // Beside the pages it is already among, it only changes its place
        // there: a page that may be changed may be.
        const reorder = Boolean(beside) && (pages[draggedId]?.parent_id ?? null) === targetId;
        if (reorder ? !canEdit(draggedId) : !canMovePage(draggedId, targetId)) {
          const dragged = pages[draggedId];
          if (dragged && (dragged.parent_id ?? null) !== targetId && dragged.id !== targetId) {
            toast(dragged.share_space_id
              ? "A shared page stays where it is shared"
              : "Only people with Full access can move a page out of a shared page", "info");
          }
          return;
        }
        const dragged = pages[draggedId];
        if (beside && target?.place && dragged && dragged.id !== beside.id) {
          if ((dragged.parent_id ?? null) !== targetId) movePage(draggedId, targetId);
          // The pages beside it keep the order the list showed them in, the
          // dragged one among them where it was let go — and the list keeps
          // that order from now on, as Notion's does.
          const shown = (targetId ? tree.children.get(targetId) : tree.roots) ?? [];
          const order = [...shown.filter((page) => page.id !== draggedId), dragged];
          const writes = reorderedRows(order, [draggedId], beside.id, target.place)
            .map(({ id, row_order }): WorkspaceMutation => ({ type: "set", path: ["pages", id, "row_order"], value: row_order }));
          if (writes.length) commitWrites(writes);
          if (preferences.sidebar_sort !== "manual") setPreference("sidebar_sort", "manual");
          return;
        }
        movePage(draggedId, targetId);
        reveal(target);
      },
    };
  });
  const actions = useMemo<TreeActions>(() => ({
    select: (pageId) => handlers.current?.select(pageId),
    toggle: (id) => handlers.current?.toggle(id),
    openMenu: (pageId, anchor) => handlers.current?.openMenu(pageId, anchor),
    rename: (id) => handlers.current?.rename(id),
    finishRename: (pageId, name) => handlers.current?.finishRename(pageId, name),
    createInside: (pageId) => handlers.current?.createInside(pageId),
    dragOver: (target, event) => handlers.current?.dragOver(target, event) ?? false,
    drop: (target, event) => handlers.current?.drop(target, event),
  }), []);

  /* A page with many pages under it — a database's rows, a long list at
     the top — lists them a step at a time, "More" below them. */
  const [steps, setSteps] = useState<Readonly<Record<string, number>>>({});
  const stepped = (key: string, pages: readonly NotePage[], depth: number, row: (page: NotePage) => ReactNode): ReactNode => {
    const count = TREE_STEP * (steps[key] ?? 1);
    if (pages.length <= count) return pages.map(row);
    return (
      <>
        {pages.slice(0, count).map(row)}
        <button
          type="button"
          className="tree-more"
          style={{ "--depth": depth } as CSSProperties}
          onClick={() => setSteps((current) => ({ ...current, [key]: (current[key] ?? 1) + 1 }))}
        >
          {Math.min(TREE_STEP, pages.length - count)} more
        </button>
      </>
    );
  };

  /** A block's row, in the tree or in Favorites. */
  const branch = (page: NotePage, depth: number, source: PageTree): ReactNode => {
    // A page holds pages — its blocks among them, a block being a page —
    // listed under it; a database, its rows.
    const children = source.children.get(page.id) ?? [];
    const open = expanded.has(page.id);
    return (
      <div className="tree-branch" key={page.id}>
        <TreeRow
          page={page}
          depth={depth}
          branch={children.length > 0 || page.kind === "database"}
          open={open}
          selected={selectedPageId === page.id}
          renaming={renaming === page.id}
          menuOpen={rowMenu?.pageId === page.id}
          editable={canEdit(page.id)}
          movable={canMovePage(page.id, undefined)}
          people={page.share_space_id ? rosters[page.share_space_id]?.members : undefined}
          me={me}
          site={page.publication?.url}
          actions={actions}
        />
        {open && children.length > 0 ? (
          <div className="tree-children" style={{ "--tree-depth": depth } as CSSProperties}>
            {stepped(page.id, children, depth + 1, (child) => branch(child, depth + 1, source))}
          </div>
        ) : null}
      </div>
    );
  };

  const accountFoot = (
    <>
      {/* Who you are: the account window, with your name, your storage and the ways out of Notes. */}
      <Tooltip label={userName} placement="top-start">
        <button
          type="button"
          ref={accountRef}
          className={`icon-btn sidebar__me ${accountOpen ? "is-active" : ""}`}
          aria-label="Account"
          aria-haspopup="dialog"
          aria-expanded={accountOpen}
          onClick={() => setAccountOpen(true)}
        >
          <ProfileAvatar src={platform?.bootstrap.user.avatarUrl} name={userName} size={18} />
        </button>
      </Tooltip>
      <Tooltip label="Trash" placement="top-start">
        <button type="button" ref={trashRef} className="icon-btn" aria-label="Trash" onClick={() => setTrashOpen(true)}>
          <Trash2 size={16} />
        </button>
      </Tooltip>
      <Tooltip label="Settings" placement="top-start">
        <button
          type="button"
          ref={settingsRef}
          className={`icon-btn ${settingsOpen ? "is-active" : ""}`}
          aria-label="Settings"
          aria-haspopup="dialog"
          aria-expanded={settingsOpen}
          onClick={() => setSettingsOpen(true)}
        >
          <Settings size={16} />
        </button>
      </Tooltip>
      {update && !updateRefused ? (
        <Tooltip label={updateLabel} placement="top-start">
          <button
            type="button"
            className="icon-btn sidebar__update"
            aria-label={updateLabel}
            onClick={() => {
              platform?.update().catch(() => setUpdateRefused(true));
            }}
          >
            <CircleArrowDown size={16} />
          </button>
        </Tooltip>
      ) : null}
    </>
  );

  const flatRow = (page: NotePage) => (
    <div className="tree-branch" key={page.id}>
      <TreeRow
        page={page}
        depth={0}
        branch={false}
        open={false}
        selected={selectedPageId === page.id}
        renaming={renaming === page.id}
        menuOpen={rowMenu?.pageId === page.id}
        editable={canEdit(page.id)}
        movable={false}
        people={page.share_space_id ? rosters[page.share_space_id]?.members : undefined}
        me={me}
        actions={actions}
      />
    </div>
  );

  const list = (
    <>
      {/* Obsidian's side panel: the views across the top, the tools for the
          one showing below them. The row shares its line with the page's top
          bar. */}
      <div className="sidebar__head">
        <div className="sidebar__views" role="tablist" aria-label="Page list" {...viewTabs}>
          {SIDEBAR_VIEWS.map((value) => ({ value, label: capitalized(value), Icon: VIEW_ICONS[value] })).map(({ value, label, Icon }) => (
            <Tooltip key={value} label={label}>
              <button
                type="button"
                role="tab"
                id={`${panelId}-${value}`}
                aria-selected={view === value}
                aria-controls={view === value ? panelId : undefined}
                aria-label={label}
                className={`sidebar__view ${view === value ? "is-active" : ""}`}
                onClick={() => setPreference("sidebar_view", value)}
              >
                <Icon size={16} />
              </button>
            </Tooltip>
          ))}
        </div>
        <span className="sidebar__head-gap" />
        <Tooltip label="Search" hint="⌘K">
          <button type="button" className="icon-btn" aria-label="Search" onClick={() => setQuickFindOpen(true)}>
            <Search size={16} />
          </button>
        </Tooltip>
        {!folded ? (
          <Tooltip label="Collapse to rail" hint="⌘\">
            <button
              type="button"
              className="icon-btn sidebar__collapse"
              aria-label="Collapse to rail"
              onClick={() => setPreference("sidebar_collapsed", true)}
            >
              <PanelLeft size={16} />
            </button>
          </Tooltip>
        ) : null}
      </div>

      <div className="sidebar__panel" role="tabpanel" id={panelId} aria-labelledby={`${panelId}-${view}`}>
        {view === "files" ? (
          <div className="sidebar__tools" role="toolbar" aria-label="Files" {...fileTools}>
            <Tooltip label="New page">
              <button type="button" className="icon-btn" aria-label="New page" onClick={() => createIn(null, "document")}>
                <SquarePen size={16} />
              </button>
            </Tooltip>
            <Tooltip label="New database">
              <button type="button" className="icon-btn" aria-label="New database" onClick={() => createIn(null, "database")}>
                <Table2 size={16} />
              </button>
            </Tooltip>
            <Tooltip label="Change sort order">
              <button
                type="button"
                className={`icon-btn ${sortMenu ? "is-active" : ""}`}
                aria-label="Change sort order"
                onClick={(event) => setSortMenu(rectOf(event.currentTarget))}
              >
                <ArrowUpNarrowWide size={16} />
              </button>
            </Tooltip>
            <Tooltip label="Collapse all">
              <button type="button" className="icon-btn" aria-label="Collapse all" onClick={() => updateExpanded(() => new Set())}>
                <ChevronsDownUp size={16} />
              </button>
            </Tooltip>
          </div>
        ) : null}

        {view === "graph" ? (
          <Suspense fallback={<div className="graph" aria-busy="true" />}>
            <GraphView
              selectedPageId={selectedPageId}
              onOpenPage={(pageId) => { selectPage(pageId); afterNavigate(); }}
              onOpenAsPage={() => { openGraph(); afterNavigate(); }}
            />
          </Suspense>
        ) : (
          <div
            ref={scrollRef}
            className={`sidebar__scroll scroller ${rootDrop ? "is-drop-target" : ""}`}
            role="tree"
            aria-label={capitalized(view)}
            onDragOver={(event) => {
              if (view !== "files" || !event.dataTransfer.types.includes(PAGE_DRAG)) return;
              event.preventDefault();
              setRootDrop(true);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setRootDrop(false);
            }}
            onDrop={(event) => {
              setRootDrop(false);
              if (view === "files") actions.drop(null, event);
            }}
          >
            {view === "files" ? (
              tree.roots.length ? stepped("", tree.roots, 0, (page) => branch(page, 0, tree)) : (
                <button type="button" className="rail-invite" onClick={() => createIn(null, "document")}>
                  <Plus size={15} />New page
                </button>
              )
            ) : null}

            {view === "favorites" ? (
              favorites.length ? favorites.map((favorite) => flatRow(favorite)) : (
                <div className="sidebar__empty">
                  <Star size={18} />
                  <p>Star a page or a block to keep it here.</p>
                </div>
              )
            ) : null}

            {view === "shared" ? (
              <>
                {sharedWithMe.length ? (
                  <section className="sidebar__group">
                    <h3 className="sidebar__group-title">Shared with you</h3>
                    {sharedWithMe.map((page) => branch(page, 0, tree))}
                  </section>
                ) : null}
                <section className="sidebar__group">
                  <h3 className="sidebar__group-title">
                    <span>Shared by you</span>
                    <Tooltip label="New shared page">
                      <button type="button" className="icon-btn icon-btn--sm" aria-label="New shared page" onClick={createShared}>
                        <Plus size={15} />
                      </button>
                    </Tooltip>
                  </h3>
                  {sharedByMe.length ? sharedByMe.map((page) => branch(page, 0, tree)) : (
                    <button type="button" className="rail-invite" onClick={createShared}>
                      <UserPlus size={15} />New shared page
                    </button>
                  )}
                </section>
                {published.length ? (
                  <section className="sidebar__group">
                    <h3 className="sidebar__group-title">Published</h3>
                    {published.map((page) => branch(page, 0, tree))}
                  </section>
                ) : null}
              </>
            ) : null}
          </div>
        )}
      </div>

      {!railed ? <footer className="sidebar__foot">{accountFoot}</footer> : null}
    </>
  );

  const menuEditable = menuPage ? canEdit(menuPage.id) : false;
  const menuTrashable = menuPage ? canTrashPage(menuPage.id) : false;

  return (
    <>
      {railed ? (
        <nav className="rail" aria-label="Notes navigation">
          <div className="rail__group">
            <Tooltip label={folded ? "All pages" : "Show the list"} hint={folded ? undefined : "⌘\\"} placement="right-start">
              <button
                type="button"
                className={`icon-btn rail__btn ${drawered ? "is-on" : ""}`}
                aria-label="All pages"
                aria-expanded={folded ? drawered : undefined}
                onClick={showList}
              >
                <PanelLeft size={17} />
              </button>
            </Tooltip>
            <Tooltip label="Search" hint="⌘K" placement="right-start">
              <button type="button" className="icon-btn rail__btn" aria-label="Search" onClick={() => setQuickFindOpen(true)}>
                <Search size={17} />
              </button>
            </Tooltip>
            <Tooltip label="New page" placement="right-start">
              <button
                type="button"
                className="icon-btn rail__btn"
                aria-label="New page"
                onClick={(event) => setNewMenu(rectOf(event.currentTarget))}
              >
                <Plus size={17} />
              </button>
            </Tooltip>
          </div>

          {/* A rail of identical file marks would be no navigation at all, so
              it carries the pages that were named on purpose: the starred
              ones. Everything else is one press away in the drawer. */}
          {favorites.length ? (
            <div className="rail__group rail__group--pages scroller">
              {favorites.map((page) => {
                const label = pageName(page);
                const current = selectedPageId === page.id;
                return (
                  <Tooltip key={page.id} label={label} placement="right-start">
                    <button
                      type="button"
                      className={`icon-btn rail__btn ${current ? "is-current" : ""}`}
                      aria-label={label}
                      aria-current={current ? "page" : undefined}
                      onClick={() => { actions.select(page.id); }}
                    >
                      {pageGlyph(page, 17)}
                    </button>
                  </Tooltip>
                );
              })}
            </div>
          ) : <div className="rail__group rail__group--pages" />}

          <div className="rail__group rail__group--foot">{accountFoot}</div>
        </nav>
      ) : null}

      <aside
        ref={asideRef}
        className={[
          "sidebar",
          // The page list is set in the reader's font, as their pages are.
          preferences.font === "default" ? "" : `sidebar--font-${preferences.font}`,
          railed ? "sidebar--drawer" : "",
          drawered ? "is-open" : "",
          resizing ? "is-resizing" : "",
        ].filter(Boolean).join(" ")}
        aria-label="Pages"
        aria-hidden={railed && !drawered ? true : undefined}
        inert={railed && !drawered ? true : undefined}
      >
        {list}
        {!railed ? (
          <div
            className={`sidebar__resize ${resizing ? "is-dragging" : ""}`}
            role="separator"
            tabIndex={0}
            aria-label="Resize the page list"
            aria-orientation="vertical"
            aria-valuenow={preferences.sidebar_width}
            aria-valuemin={SIDEBAR_MIN_WIDTH}
            aria-valuemax={sidebarCeiling()}
            onPointerDown={onResizeStart}
            onKeyDown={(event) => {
              const next = seamKey(event, { value: preferences.sidebar_width, min: SIDEBAR_MIN_WIDTH, max: sidebarCeiling(), grows: "right" });
              if (next === null) return;
              event.preventDefault();
              if (next !== preferences.sidebar_width) setPreference("sidebar_width", next);
            }}
          />
        ) : null}
      </aside>

      {drawered ? (
        <button className="sidebar__scrim is-shown" aria-label="Close the page list" onClick={() => setDrawerOpen(false)} />
      ) : null}

      <Popover open={Boolean(newMenu)} anchor={newMenu} placement="bottom-start" label="New" onDismiss={() => setNewMenu(null)}>
        <MenuList label="New" autoFocus>
          <MenuItem icon={<FileText size={16} />} label="Page" onSelect={() => createIn(null, "document")} />
          <MenuItem icon={<Table2 size={16} />} label="Database" onSelect={() => createIn(null, "database")} />
        </MenuList>
      </Popover>

      <Popover open={Boolean(sortMenu)} anchor={sortMenu} placement="bottom-start" label="Sort" onDismiss={() => setSortMenu(null)}>
        <MenuList label="Sort" autoFocus>
          {SORTS.map((sort, index) => (
            <div key={sort}>
              {index === 1 || index === 3 || index === 5 ? <MenuDivider /> : null}
              <MenuItem
                label={SORT_LABELS[sort]}
                selected={preferences.sidebar_sort === sort}
                onSelect={() => { setPreference("sidebar_sort", sort); setSortMenu(null); }}
              />
            </div>
          ))}
        </MenuList>
      </Popover>

      <Popover
        open={Boolean(rowMenu)}
        anchor={rowMenu?.anchor ?? null}
        placement="bottom-start"
        label="Page actions"
        onDismiss={() => setRowMenu(null)}
      >
        {menuPage ? (
          <MenuList label="Page actions" autoFocus>
            <MenuItem
              icon={<Star size={16} />}
              label={isFavorite(menuPage.id) ? "Remove from favorites" : "Add to favorites"}
              onSelect={() => { toggleFavorite(menuPage.id); setRowMenu(null); }}
            />
            <MenuItem icon={<UserPlus size={16} />} label="Share…" onSelect={() => { selectPage(menuPage.id); requestShare(menuPage.id); setRowMenu(null); }} />
            <MenuItem icon={<Link size={16} />} label="Copy link" onSelect={() => { copyPageLink(menuPage.id); setRowMenu(null); }} />
            {menuEditable ? (
              <>
                <MenuItem icon={<Copy size={16} />} label="Duplicate" onSelect={() => { duplicatePage(menuPage.id); setRowMenu(null); }} />
                <MenuItem icon={<FileText size={16} />} label="Rename" onSelect={() => { setRenaming(menuPage.id); setRowMenu(null); }} />
              </>
            ) : null}
            {menuTrashable ? (
              <>
                <MenuDivider />
                <MenuItem
                  icon={<Trash2 size={16} />}
                  label="Move to trash"
                  tone="danger"
                  onSelect={() => { archivePage(menuPage.id); setRowMenu(null); toast("Moved to trash", "success"); }}
                />
              </>
            ) : null}
          </MenuList>
        ) : null}
      </Popover>

      {accountOpen ? <AccountWindow anchor={accountRef.current ? rectOf(accountRef.current) : null} onClose={() => setAccountOpen(false)} /> : null}
      {trashOpen ? <TrashMenu anchor={trashRef.current ? rectOf(trashRef.current) : null} onClose={() => setTrashOpen(false)} /> : null}
      {settingsOpen ? <SettingsWindow anchor={settingsRef.current ? rectOf(settingsRef.current) : null} onClose={() => setSettingsOpen(false)} /> : null}
    </>
  );
}
