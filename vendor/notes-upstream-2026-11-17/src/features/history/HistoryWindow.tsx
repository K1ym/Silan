import { History, RotateCcw, X } from "lucide-react";
import { useMemo, useState } from "react";
import type { PageVersion } from "../../core/types";
import { useWorkspace } from "../../app/workspace-context";
import { useUi } from "../../app/ui-context";
import { useWorkspaceState } from "../../app/workspace-store";
import { isCurrent, versionList } from "../../core/versions";
import { Modal } from "../../components/Modal";
import { personName, ProfileAvatar } from "../../components/ProfileAvatar";
import { DocumentEditor } from "../editor/DocumentEditor";
import { useReading } from "../../app/useReading";
import { clockTime, dayName } from "../../core/when";

/** What a checkpoint says of itself, when it says more than that the page
 *  was edited — which every one of them was. */
const PLAIN_SUMMARY = "Edited page";

/** A page's history, as Notion's is: one window over the page, the version
 *  picked read on its left and the versions on its right, newest first,
 *  each by its time and who wrote it, Restore at their foot. It opens on
 *  the newest; the page as it is now is the page behind it, never a row. A
 *  checkpoint that is the page now is not one either. */
export function HistoryWindow({
  pageId,
  open,
  onClose,
}: {
  /** The page whose history it is: the page open, if there is one. */
  pageId: string | null;
  open: boolean;
  onClose(): void;
}) {
  const { restoreVersion, rosters, platform } = useWorkspace();
  const { toast } = useUi();
  const page = useWorkspaceState((state) => (pageId ? state.pages[pageId] : undefined));
  useReading(open && pageId ? `history:${pageId}` : null, (document) => document.openHistory(pageId!));
  const stored = useWorkspaceState((state) => (pageId ? state.versions[pageId] : undefined));
  const versions = useMemo(() => {
    const all = versionList(stored);
    const latest = all.at(-1);
    return latest && page && isCurrent(latest, page) ? all.slice(0, -1) : all;
  }, [page, stored]);
  /* The version picked; none picked yet, the newest. */
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [openedFor, setOpenedFor] = useState({ open, pageId });
  // It opens on the newest, whichever page it opens for.
  if (openedFor.open !== open || openedFor.pageId !== pageId) {
    setOpenedFor({ open, pageId });
    setPickedId(null);
  }
  const selected = versions.find((version) => version.id === pickedId) ?? versions.at(-1);

  const groups = useMemo(() => {
    const result = new Map<string, PageVersion[]>();
    for (const version of versions.toReversed()) {
      const key = dayName(version.created_at);
      result.set(key, [...(result.get(key) ?? []), version]);
    }
    return [...result.entries()];
  }, [versions]);

  /* Who wrote a version: the member themselves, then whoever shares a space
     with them — each with the picture they go by. */
  const me = platform?.bootstrap.user;
  const author = (version: PageVersion) => {
    if (me && version.author_id === me.id) return me;
    return Object.values(rosters).flatMap((space) => space.members).find((item) => item.id === version.author_id);
  };

  return (
    <Modal open={open && Boolean(pageId)} label="Page history" className="history" onClose={onClose}>
      <div className="history__page scroller">
        {selected ? (
          <DocumentEditor key={selected.id} page={selected.snapshot} readOnly historical />
        ) : (
          <div className="history__none">
            <History size={22} strokeWidth={1.6} />
            No earlier versions
          </div>
        )}
      </div>
      <div className="history__side">
        <header className="history__head">
          <h2>Page history</h2>
          {/* The keyboard starts on the version read, or here while there
              is none yet. */}
          <button type="button" className="icon-btn" aria-label="Close page history" data-autofocus={selected ? undefined : true} onClick={onClose}>
            <X size={17} />
          </button>
        </header>
        <div className="history__list scroller" role="listbox" aria-label="Versions">
          {groups.map(([group, items]) => (
            <section key={group}>
              <h3 className="history__day">{group}</h3>
              {items.map((version) => {
                const person = author(version);
                const name = person ? personName(person) : version.author_name;
                const picked = selected?.id === version.id;
                return (
                  <button
                    type="button"
                    role="option"
                    aria-selected={picked}
                    data-autofocus={picked || undefined}
                    key={version.id}
                    className={`history__item ${picked ? "is-selected" : ""}`}
                    onClick={() => setPickedId(version.id)}
                  >
                    <span className="history__time">{clockTime(version.created_at)}</span>
                    <span className="history__author">
                      <ProfileAvatar src={person?.avatarUrl} name={name} size={16} />
                      {name}
                    </span>
                    {version.summary && version.summary !== PLAIN_SUMMARY ? (
                      <span className="history__summary">{version.summary}</span>
                    ) : null}
                  </button>
                );
              })}
            </section>
          ))}
        </div>
        {selected && pageId ? (
          <footer className="history__foot">
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => {
                restoreVersion(pageId, selected);
                toast("Version restored", "success");
                onClose();
              }}
            >
              <RotateCcw size={15} />Restore
            </button>
          </footer>
        ) : null}
      </div>
    </Modal>
  );
}
