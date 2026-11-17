import { useState } from "react";
import { MenuItem, MenuList } from "../../components/Menu";
import { Popover } from "../../components/Popover";
import { ProfileAvatar } from "../../components/ProfileAvatar";
import { Tooltip } from "../../components/Tooltip";
import { rectOf, type AnchorRect } from "../../hooks/useAnchoredPosition";

/** Someone else on the page: who, and whether their caret is in it. */
export interface PageFace {
  userId: string;
  name: string;
  avatarUrl?: string | null;
  editing: boolean;
}

/** The most faces drawn before the rest are a count. */
const SHOWN = 3;
/** How long a caret jumped to says it is the one. */
const CALLED_MS = 1400;

/** Scrolls the page to `userId`'s caret, as RemoteCarets draws it, and makes
 *  its name flag pulse. Nothing when it is not drawn here (in a folded
 *  block, or on a part of the page not open). */
function jumpTo(userId: string): void {
  const caret = document.querySelector<HTMLElement>(`.remote-carets [data-caret-for="${CSS.escape(userId)}"] .remote-caret`);
  if (!caret) return;
  caret.scrollIntoView({ block: "center" });
  caret.classList.remove("is-called");
  // Read the layout so the pulse starts again when pressed twice.
  void caret.offsetWidth;
  caret.classList.add("is-called");
  window.setTimeout(() => caret.classList.remove("is-called"), CALLED_MS);
}

/* Who else is on this page, as Notion's bar has them: up to three faces,
   then how many more, which lists everyone. Each says whether they are
   editing or only viewing; pressed, an editor's face scrolls to their caret. */
export function PageFaces({ faces }: { faces: readonly PageFace[] }) {
  const [listAnchor, setListAnchor] = useState<AnchorRect | null>(null);
  if (!faces.length) return null;
  // Three faces, then how many more, as the page list counts who it is shared with.
  const shown = faces.slice(0, SHOWN);
  const more = faces.length - shown.length;

  return (
    <div className="avatar-stack" aria-label={`${faces.length} other ${faces.length === 1 ? "person" : "people"} here`}>
      {shown.map((face) => (
        <Tooltip key={face.userId} label={face.name} hint={face.editing ? "Editing" : "Viewing"}>
          <button
            type="button"
            className="avatar-stack__face"
            aria-label={`${face.name}, ${face.editing ? "editing" : "viewing"}`}
            aria-disabled={!face.editing}
            onClick={() => { if (face.editing) jumpTo(face.userId); }}
          >
            <ProfileAvatar src={face.avatarUrl} name={face.name} size={20} online />
          </button>
        </Tooltip>
      ))}
      {more ? (
        <button
          type="button"
          className="avatar-stack__more"
          aria-label={`Everyone here: ${faces.length} people`}
          aria-haspopup="menu"
          onClick={(event) => setListAnchor(rectOf(event.currentTarget))}
        >
          +{more}
        </button>
      ) : null}
      <Popover open={Boolean(listAnchor)} anchor={listAnchor} placement="bottom-end" label="People here" onDismiss={() => setListAnchor(null)}>
        <MenuList label="People here" autoFocus>
          {faces.map((face) => (
            <MenuItem
              key={face.userId}
              icon={<ProfileAvatar src={face.avatarUrl} name={face.name} size={18} />}
              label={face.name}
              hint={face.editing ? "Editing" : "Viewing"}
              disabled={!face.editing}
              onSelect={() => { setListAnchor(null); jumpTo(face.userId); }}
            />
          ))}
        </MenuList>
      </Popover>
    </div>
  );
}
