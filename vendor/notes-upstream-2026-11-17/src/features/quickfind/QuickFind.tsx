import { Search } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { Modal } from "../../components/Modal";
import { imeComposing } from "../../core/keyboard";
import { pageName } from "../../core/block-tree";
import type { NotePage } from "../../core/types";
import { useWorkspace } from "../../app/workspace-context";
import { useUi } from "../../app/ui-context";
import { useWorkspaceState } from "../../app/workspace-store";
import { pageGlyph } from "../editor/block-registry";
import { useReading } from "../../app/useReading";
import type { Found } from "../../platform/workspace-document";
import { quickFind, type Hit } from "./quick-find";

const NONE: readonly Found[] = [];
/** How long typing rests before Terminus is asked. */
const SEARCH_WAIT_MS = 150;

/** ⌘K. Titles first, then the first line of body text that matches — enough to
 *  tell two similarly named pages apart without becoming a search product. */
export function QuickFind() {
  const { selectPage, document } = useWorkspace();
  const { quickFindOpen, setQuickFindOpen } = useUi();
  // Closed, it reads nothing — and is not redrawn as pages change.
  const allPages = useWorkspaceState((state) => (quickFindOpen ? state.pages : null));
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();

  useEffect(() => {
    if (quickFindOpen) {
      setQuery("");
      setActive(0);
    }
  }, [quickFindOpen]);

  // What Terminus finds by the words — pages whose paragraphs are not read,
  // rows — and those pages read while they are shown.
  const [found, setFound] = useState<{ text: string; pages: Found[] } | null>(null);
  const text = query.trim();
  useEffect(() => {
    if (!quickFindOpen || !document || !text) return undefined;
    let current = true;
    const timer = setTimeout(() => {
      void document.search(text, 12).then((pages) => {
        if (current) setFound({ text, pages });
      }, () => undefined);
    }, SEARCH_WAIT_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [document, quickFindOpen, text]);
  const shown = found && found.text === text ? found.pages : NONE;
  const ids = shown.map((page) => page.pageId).sort().join(",");
  useReading(ids ? `found:${ids}` : null, (workspace) => {
    const readings = ids.split(",").map((id) => workspace.openPage(id));
    return { ready: Promise.all(readings.map((reading) => reading.ready)).then(() => undefined), release: () => readings.forEach((reading) => reading.release()) };
  });

  const hits = useMemo<Hit[]>(() => (allPages ? quickFind(allPages, query, shown) : []), [allPages, query, shown]);

  const open = (page: NotePage) => {
    selectPage(page.id);
    setQuickFindOpen(false);
  };

  return (
    <Modal open={quickFindOpen} label="Search pages" className="quickfind" onClose={() => setQuickFindOpen(false)}>
      <div className="quickfind__input">
        <Search size={18} />
        <input
          data-autofocus
          value={query}
          placeholder="Search pages…"
          aria-label="Search pages"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={hits[active] ? `${listId}-${active}` : undefined}
          onChange={(event) => { setQuery(event.target.value); setActive(0); }}
          onKeyDown={(event) => {
            if (imeComposing(event)) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const delta = event.key === "ArrowDown" ? 1 : -1;
              setActive((index) => (index + delta + hits.length) % Math.max(1, hits.length));
              return;
            }
            if (event.key === "Enter" && hits[active]) {
              event.preventDefault();
              open(hits[active].page);
            }
          }}
        />
      </div>

      <div className="menu scroller" id={listId} role="listbox" aria-label="Results">
        {hits.length ? hits.map((hit, index) => (
          <button
            type="button"
            key={hit.page.id}
            id={`${listId}-${index}`}
            tabIndex={-1}
            role="option"
            aria-selected={index === active}
            className={`menu__item ${index === active ? "is-active" : ""}`}
            onPointerMove={() => setActive(index)}
            onClick={() => open(hit.page)}
          >
            <span className="menu__icon" aria-hidden="true">{pageGlyph(hit.page)}</span>
            <span className="menu__copy">
              <span className="menu__label">{pageName(hit.page)}</span>
              {hit.excerpt ? <span className="menu__description">{hit.excerpt}</span> : null}
            </span>
            {hit.crumb ? <span className="quickfind__crumb">{hit.crumb}</span> : null}
          </button>
        )) : (
          <div className="slash__empty">{query.trim() ? `No pages match “${query.trim()}”` : "No pages yet"}</div>
        )}
      </div>
    </Modal>
  );
}
