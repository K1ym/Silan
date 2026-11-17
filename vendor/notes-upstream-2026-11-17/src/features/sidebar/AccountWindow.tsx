import { places, type AccountStorage, type DataUsage } from "@terminus-ai/sdk";
import { useEffect, useState, type CSSProperties } from "react";
import app from "../../../schema";
import terminusMark from "../../assets/terminus-mark.png";
import { Popover } from "../../components/Popover";
import { personName, ProfileAvatar } from "../../components/ProfileAvatar";
import { formatFileSize } from "../../core/files";
import { imeComposing } from "../../core/keyboard";
import type { AnchorRect } from "../../hooks/useAnchoredPosition";
import { useUi } from "../../app/ui-context";
import { useWorkspace } from "../../app/workspace-context";

const GB = 1024 ** 3;

/** The most a feature request says. */
const REQUEST_CHARACTERS = 2000;

/** "5", "1.8", "12.3": a figure in gigabytes, a whole one bare. */
const gigabytes = (bytes: number) => (bytes / GB).toFixed(bytes >= 100 * GB ? 0 : 1).replace(/\.0$/u, "");

/** "386.4 MB", "2.1 GB": a file's size as Notes writes one, in gigabytes
 *  from one. */
const size = (bytes: number) => (bytes < GB ? formatFileSize(bytes) : `${gigabytes(bytes)} GB`);

/** The account's figure: "1.8 of 5 GB", or "386.4 MB of 5 GB" while less
 *  than a gigabyte is used — and "3.7 MB of 64 MB" for an account given
 *  less than a gigabyte in all, as a Test world's person is. */
function accountFigure({ quotaBytes, usedBytes }: AccountStorage): string {
  if (quotaBytes < GB) return `${size(usedBytes)} of ${size(quotaBytes).replace(/\.0 /u, " ")}`;
  return `${usedBytes < GB ? formatFileSize(usedBytes) : gigabytes(usedBytes)} of ${gigabytes(quotaBytes)} GB`;
}

/** Why a request was not sent, in a line. */
function unsent(error: unknown): string {
  switch ((error as { code?: unknown } | null)?.code) {
    case "grant_required":
      return "Not sent: sharing it wasn't allowed";
    case "offline":
      return "Not sent: you're offline";
    case "rate_limited":
      return "Not sent: that's the most for today";
    default:
      return "Not sent. Try again";
  }
}

/** Why an export was not made, in a line. */
function unexported(error: unknown): string {
  switch ((error as { code?: unknown } | null)?.code) {
    case "payload_too_large":
      return "Not exported: too much for one file";
    case "offline":
      return "Not exported: you're offline";
    case "held_on_device": {
      const device = (error as { details?: { device_name?: unknown } }).details?.device_name;
      return typeof device === "string" && device ? `Not exported: kept on ${device}` : "Not exported: kept on a desktop";
    }
    default:
      return "Not exported. Try again";
  }
}

/** The browser saves `file` as `name`, as a download link of its own does,
 *  without leaving the page. */
function save(file: Blob, name: string) {
  const address = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = address;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // The download holds its bytes once it has begun.
  window.setTimeout(() => URL.revokeObjectURL(address), 60_000);
}

/** The account window, opening up from the avatar at the sidebar's foot: who
 *  is signed in and their storage; the way to the desk — or, from a window
 *  on the desk, to Notes in a tab of its own; Notes' page, its feature
 *  requests and its fork; and everything the member keeps in Notes, as a
 *  file. A feature request is written in the same window. */
export function AccountWindow({ anchor, onClose }: { anchor: AnchorRect | null; onClose(): void }) {
  const [writing, setWriting] = useState(false);
  return (
    <Popover
      open
      anchor={anchor}
      placement="top-start"
      className="pop--window"
      role="dialog"
      label={writing ? "Feature request" : "Account"}
      onDismiss={onClose}
    >
      {writing ? <RequestForm onSent={onClose} /> : <Account onRequest={() => setWriting(true)} onLeave={onClose} />}
    </Popover>
  );
}

function Account({ onRequest, onLeave }: { onRequest(): void; onLeave(): void }) {
  const { platform } = useWorkspace();
  const { toast } = useUi();
  const [usage, setUsage] = useState<DataUsage | null>(null);
  const [failed, setFailed] = useState(false);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!platform) return;
    let current = true;
    platform.usage().then(
      (value) => {
        if (current) setUsage(value);
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [platform]);

  const user = platform?.bootstrap.user;
  const name = user ? personName(user) : "Notes";
  /** Somewhere of Terminus's own, leaving this window. */
  const go = (place: () => void) => () => {
    place();
    onLeave();
  };

  /** Everything the member keeps in Notes, saved here as one zip: their
   *  pages and databases, their spaces', and the pictures and files in
   *  them. */
  async function exportData() {
    if (!platform || exporting) return;
    setExporting(true);
    try {
      save(await platform.exportData(), "Notes.zip");
      toast("Exported Notes.zip", "success");
      onLeave();
    } catch (error) {
      toast(unexported(error), "error");
      setExporting(false);
    }
  }

  return (
    <div className="account">
      <div className="account__who">
        <ProfileAvatar src={user?.avatarUrl} name={name} size={32} />
        <div className="account__id">
          <span className="account__name">{name}</span>
          <Storage usage={usage} failed={failed} />
        </div>
      </div>
      {/* A window on the desk is already on the desk: it offers Notes in a
          tab of its own, as the Store's Open in New Tab. */}
      <button type="button" className="account__home" onClick={go(places.onDesk ? () => places.openInTab() : () => places.openDesk())}>
        <img src={terminusMark} width={22} height={22} alt="" />
        {places.onDesk ? "Open in new tab" : "Open Desktop"}
      </button>
      <div className="account__links">
        <button type="button" className="account__link" onClick={go(() => places.openAppPage())}>
          Profile page
        </button>
        <button type="button" className="account__link" onClick={onRequest}>
          Feature requests
        </button>
        <button type="button" className="account__link" onClick={go(() => places.openAppPage({ fork: true }))}>
          Customize my own
        </button>
        <button type="button" className="account__link" aria-busy={exporting || undefined} onClick={() => void exportData()}>
          {exporting ? "Exporting…" : "Export my data"}
        </button>
      </div>
    </div>
  );
}

/** What Notes keeps as a part of all the person keeps in Terminus: the
 *  figures under their name, and one bar. Read again each time the window
 *  opens. */
function Storage({ usage, failed }: { usage: DataUsage | null; failed: boolean }) {
  const account = usage?.account;
  if (failed || (usage && !account?.quotaBytes)) {
    return <span className="account__figures">Can't measure storage right now</span>;
  }
  if (!usage || !account) {
    return (
      <span className="account__storage" aria-busy="true">
        <span className="account__figures"><span className="account__pending" aria-hidden="true" /></span>
        <span className="account__bar" />
      </span>
    );
  }
  const { quotaBytes, usedBytes } = account;
  // Notes' part of the bar never vanishes while it keeps anything.
  const notes = Math.min(100, Math.max(usage.bytes > 0 ? 2 : 0, (usage.bytes / quotaBytes) * 100));
  const rest = Math.max(0, Math.min(100, (usedBytes / quotaBytes) * 100) - notes);
  return (
    <span className={`account__storage ${usedBytes >= quotaBytes * 0.9 ? "is-full" : ""}`}>
      <span className="account__figures">
        Notes {size(usage.bytes)} ·{" "}
        <span className="account__total" title={`Terminus storage: ${usedBytes.toLocaleString()} of ${quotaBytes.toLocaleString()} bytes`}>
          {accountFigure(account)}
        </span>
      </span>
      <span className="account__bar" aria-hidden="true">
        <span className="account__share account__share--notes" style={{ "--share": `${notes}%` } as CSSProperties} />
        <span className="account__share" style={{ "--share": `${rest}%` } as CSSProperties} />
      </span>
    </span>
  );
}

/** A feature request, sent to Notes' maintainers on its channel. The first
 *  one asks the person, on Terminus's own sheet, to share what they write;
 *  Send is a press, which the sheet needs to open, and once it closes the
 *  same send goes again. */
function RequestForm({ onSent }: { onSent(): void }) {
  const { toast } = useUi();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const words = text.trim();

  async function send() {
    if (!words || sending) return;
    setSending(true);
    try {
      await app.feature_requests.send({ text: words });
      toast("Request sent", "success");
      onSent();
    } catch (error) {
      // The words stay, to send again.
      toast(unsent(error), "error");
      setSending(false);
    }
  }

  return (
    <form
      className="request"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <textarea
        autoFocus
        className="request__field"
        aria-label="Feature request"
        placeholder="What would you like Notes to do?"
        maxLength={REQUEST_CHARACTERS}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (imeComposing(event) || event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
          event.preventDefault();
          void send();
        }}
      />
      <div className="request__foot">
        <button type="submit" className="request__send" disabled={!words || sending}>
          Send
        </button>
      </div>
    </form>
  );
}
