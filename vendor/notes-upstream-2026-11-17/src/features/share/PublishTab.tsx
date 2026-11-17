import { ArrowUpRight, Copy, Globe } from "lucide-react";
import { useId, useState } from "react";
import type { PublicationAccess, PublicationAudience } from "@terminus-ai/sdk";
import app from "../../../schema";
import { useWorkspace } from "../../app/workspace-context";
import { useUi } from "../../app/ui-context";
import { useWorkspaceStore } from "../../app/workspace-store";
import { Switch } from "../../components/Switch";
import { Tooltip } from "../../components/Tooltip";
import { grantOf } from "../../core/publish";
import { imeComposing } from "../../core/keyboard";
import type { NotePage } from "../../core/types";

/** A link's name, as Terminus takes one: lowercase letters, digits and
 *  dashes, no dash first or last. */
const LINK_NAME = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u;
const NAME_RULE = "Lowercase letters, digits and dashes, with no dash first or last";

/** The Share dialog's Publish tab (spec/notes-publish), laid out as
 *  Notion's is: the page for whoever holds its link. Before, what that
 *  means and Publish; after, its link — one field, its last part, the name,
 *  typed in place — what visitors may do, each a switch, and at its foot
 *  Unpublish and View site. The member who published it changes it and
 *  takes it down; everyone who opens the dialog sees its link. */
export function PublishTab({ page }: { page: NotePage }) {
  const { document, platform, spaceOf, updatePage } = useWorkspace();
  const store = useWorkspaceStore();
  const { toast } = useUi();
  const [busy, setBusy] = useState(false);
  const published = page.publication;
  const mine = Boolean(published && platform && published.owner === platform.bootstrap.user.id);

  const copy = (url: string) => {
    void navigator.clipboard.writeText(url)
      .then(() => toast("Link copied to clipboard", "success"))
      .catch(() => toast("Could not copy that link", "error"));
  };

  const publish = async () => {
    if (!platform || !document || busy) return;
    setBusy(true);
    try {
      // What it carries — a database's rows among them — read first.
      const release = await document.loadSubtree(page.id);
      release();
      const { records, where, files, covers, names } = grantOf(page, store.getState().pages);
      const made = await app.publications.create({ records, where, files, spaceId: spaceOf(page.id) ?? null });
      updatePage(page.id, { publication: { id: made.id, url: made.url, owner: platform.bootstrap.user.id, files: made.files, covers, names } });
      copy(made.url);
    } catch {
      toast("Could not publish this page", "error");
    } finally {
      setBusy(false);
    }
  };

  const unpublish = async () => {
    if (!published || busy) return;
    setBusy(true);
    try {
      await app.publications.delete(published.id);
    } catch {
      // Gone already: the page keeps no link either way.
    } finally {
      updatePage(page.id, { publication: undefined });
      setBusy(false);
    }
  };

  const change = async (input: { access?: PublicationAccess; audience?: PublicationAudience; name?: string }) => {
    if (!published) return false;
    try {
      const changed = await app.publications.update(published.id, input);
      updatePage(page.id, { publication: { ...published, url: changed.url, audience: changed.audience, access: changed.access } });
      if (input.name) toast("The link changed: the old one no longer opens it", "success");
      return true;
    } catch {
      // A name refused is said under its field, which keeps it.
      if (!input.name) toast("Could not change the link", "error");
      return false;
    }
  };

  if (!published) {
    return (
      <div className="publish publish--off">
        <Globe size={22} className="publish__globe" />
        <p className="publish__about">Anyone with the link can read this page.</p>
        <button type="button" className="btn btn--primary publish__go" disabled={busy || !platform} onClick={() => void publish()}>
          {busy ? "Publishing…" : "Publish"}
        </button>
      </div>
    );
  }
  return (
    <>
      <div className="publish">
        <PublishedLink url={published.url} editable={mine} onRename={(name) => change({ name })} onCopy={() => copy(published.url)} />
        {mine ? (
          <>
            <label className="publish__row">
              <span>Allow editing</span>
              <Switch
                label="Allow editing"
                checked={(published.access ?? "read") === "write"}
                onChange={(on) => void change({ access: on ? "write" : "read" })}
              />
            </label>
            <label className="publish__row">
              <span>Require sign-in</span>
              <Switch
                label="Require sign-in"
                checked={(published.audience ?? "anyone") === "signed_in"}
                onChange={(on) => void change({ audience: on ? "signed_in" : "anyone" })}
              />
            </label>
          </>
        ) : null}
      </div>
      <footer className="share__access">
        {mine ? <button type="button" className="btn publish__off" disabled={busy} onClick={() => void unpublish()}>Unpublish</button> : null}
        <a className="btn btn--outline publish__site" href={published.url} target="_blank" rel="noreferrer">
          View site<ArrowUpRight size={14} />
        </a>
      </footer>
    </>
  );
}

/** The published link as one field: where it lives, then its name — typed
 *  in place by the member who published it, kept on Enter or on leaving the
 *  field (Escape closes the dialog, and drops it) — and Copy at its end. A
 *  name it cannot keep stays in the field, with why under it, until it is
 *  mended: checked on leaving the field, then as it is typed. */
function PublishedLink({ url, editable, onRename, onCopy }: {
  url: string;
  editable: boolean;
  onRename(name: string): Promise<boolean>;
  onCopy(): void;
}) {
  const link = new URL(url);
  const current = link.pathname.split("/").at(-1) ?? "";
  const base = `${link.host}${link.pathname.slice(0, link.pathname.length - current.length)}`;
  const [name, setName] = useState(current);
  const [shownFor, setShownFor] = useState(current);
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  // A name changed from elsewhere (or by this field, once saved) is shown.
  if (shownFor !== current) {
    setShownFor(current);
    setName(current);
    setError(null);
  }
  const keep = () => {
    if (name === current) {
      setError(null);
      return;
    }
    if (!LINK_NAME.test(name)) {
      setError(NAME_RULE);
      return;
    }
    setError(null);
    void onRename(name).then((done) => { if (!done) setError("That name is taken, or not one a link can carry"); });
  };

  return (
    <div className="publish__field">
      <div className={`publish__link ${error ? "is-invalid" : ""}`}>
        <span className="publish__base" title={url}>{base}</span>
        {editable ? (
          <input
            className="publish__name"
            value={name}
            maxLength={64}
            spellCheck={false}
            aria-label="Link name"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => {
              const next = event.target.value.toLowerCase();
              setName(next);
              if (error && (next === current || LINK_NAME.test(next))) setError(null);
            }}
            onKeyDown={(event) => { if (event.key === "Enter" && !imeComposing(event)) event.currentTarget.blur(); }}
            onBlur={keep}
          />
        ) : <span className="publish__name">{current}</span>}
        <Tooltip label="Copy link">
          <button type="button" className="icon-btn publish__copy" aria-label="Copy published link" onClick={onCopy}>
            <Copy size={14} />
          </button>
        </Tooltip>
      </div>
      {error ? <p id={errorId} className="publish__error">{error}</p> : null}
    </div>
  );
}
