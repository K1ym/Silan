/* oxlint-disable react/exhaustive-effect-dependencies -- Image width changes invalidate native inline picture measurements. */
import { useEffect, useRef } from "react";
import { MENTION_CHAR, mentionFromAttributes } from "../../core/inline-content.ts";
import type { Mention, StoredFile } from "../../core/types.ts";
import type { ShownFile } from "./file-store.ts";
import { landingAt, type Spot } from "./drop-spot.ts";
import { carry } from "./carry.ts";
import type { UploadState } from "./MediaBlocks.tsx";
import { SIZES } from "./EmbedBlock.tsx";

type Picture = Extract<Mention, { kind: "image" }>;
/** What its sides size: a picture, or a card. */
type Sized = Extract<Mention, { kind: "image" | "card" }>;

const TOKEN = '.mention[data-mention="image"]';
const SIZED = '.mention:is([data-mention="image"], [data-mention="card"])';
/** What a press carries: a picture, a card, or a link to a page — a
 *  sub-page's own line is nothing but one, and its mark at the start of the
 *  line carries it too. */
const CARRIED = '.mention:is([data-mention="image"], [data-mention="card"], [data-mention="page"])';
const LINE_MARK = ".is-link-line .block__page-toggle";
/** How near its left or right edge a press on a picture sizes it: the room
 *  its side bar stands in. */
const EDGE = 12;
const LEAST = 32;

function pictureOf(token: HTMLElement): Picture | null {
  const mention = mentionFromAttributes((name) => token.getAttribute(`data-${name}`) ?? undefined);
  return mention?.kind === "image" ? mention : null;
}

function sizedOf(token: HTMLElement): Sized | null {
  const mention = mentionFromAttributes((name) => token.getAttribute(`data-${name}`) ?? undefined);
  return mention?.kind === "image" || mention?.kind === "card" ? mention : null;
}

/** How narrow and how wide its sides may draw it, in a column `widest`
 *  wide: a picture from a thumb's width to the column, a card as Notion's
 *  are (EmbedBlock's SIZES). */
function bounds(mention: Sized, widest: number): { least: number; most: number } {
  if (mention.kind === "image") return { least: LEAST, most: widest };
  const { embed } = mention;
  const size =
    embed.provider === "x"
      ? SIZES.post
      : embed.provider === "page"
        ? SIZES.page
        : embed.vertical
          ? SIZES.short
          : SIZES.video;
  return { least: size.least, most: Math.min(widest, "most" in size ? size.most : widest) };
}

/** The side of a picture a point is on — where its bars stand, the handles
 *  that size it, as Notion's and a card's do — or null. A picture too narrow
 *  to keep a middle to carry it by between its two has none. */
function edgeAt(token: HTMLElement, x: number): "left" | "right" | null {
  const box = token.getBoundingClientRect();
  if (box.width < EDGE * 4) return null;
  if (x < box.left + EDGE) return "left";
  if (x > box.right - EDGE) return "right";
  return null;
}

export function usePictures({
  root,
  readOnly,
  uploads,
  progress,
  show,
  resize,
  move,
}: {
  /** The blocks, once they are drawn. */
  root: HTMLElement | null;
  readOnly: boolean;
  /** Pictures on their way up, by their file's path. */
  uploads: Readonly<Record<string, UploadState>>;
  /** The fraction sent of each upload in flight, by file path. */
  progress?: Readonly<Record<string, number>> | undefined;
  show(file: StoredFile): ShownFile;
  /** A picture or a card let go at a new width: the editor writes it. */
  resize(token: HTMLElement, mention: Sized, width: number): void;
  /** A picture, a card, or a link, carried to where it lands: the editor moves it. */
  move(token: HTMLElement, mention: Mention, to: Spot): void;
}) {
  const context = useRef({ show, resize, move, readOnly, uploads, progress });
  const repaint = useRef<() => void>(() => {});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useEffect(() => {
    context.current = { show, resize, move, readOnly, uploads, progress };
  });
  // An upload's state is drawn on its picture: faded on its way, marked
  // when it failed (a click tries it again).
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useEffect(() => repaint.current(), [uploads, progress]);

  /* Paints every picture drawn under `root` — whenever the words are drawn
     again, which replaces the tokens — and lets go of the ones gone. */
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the browser interaction in sync with the active editor view.
  useEffect(() => {
    const element = root;
    if (!element) return;
    const shown = new Map<HTMLElement, { path: string; view: ShownFile }>();
    const paint = () => {
      for (const [token, held] of shown) {
        if (
          token.isConnected &&
          token.closest(TOKEN) === token &&
          pictureOf(token)?.file.path === held.path
        )
          continue;
        held.view.release();
        shown.delete(token);
      }
      for (const token of element.querySelectorAll<HTMLElement>(SIZED)) {
        // A page shown in place has an editor of its own, which paints it.
        if (token.closest(".blocks") !== element) continue;
        // Alone on its line, it stands where the line's words would start.
        const words = token
          .closest(".block__editable")
          ?.textContent?.replace(MENTION_CHAR, "")
          .trim();
        if (words) delete token.dataset.alone;
        else token.dataset.alone = "";
        // A card's own drawing is cards.tsx's.
        if (!token.matches(TOKEN)) continue;
        const path = pictureOf(token)?.file.path ?? "";
        const upload = context.current.uploads[path];
        if (upload) token.dataset.upload = upload;
        else if (token.dataset.upload) delete token.dataset.upload;
        const sent = upload === "uploading" ? context.current.progress?.[path] : undefined;
        if (sent !== undefined) token.style.setProperty("--upload-progress", String(sent));
        else token.style.removeProperty("--upload-progress");
        if (shown.has(token)) continue;
        const picture = pictureOf(token);
        if (!picture) continue;
        const view = context.current.show(picture.file);
        shown.set(token, { path: picture.file.path, view });
        view.ready
          .then((url) => {
            token.style.backgroundImage = `url("${url}")`;
          })
          .catch(() => {
            token.dataset.state = "missing";
          });
      }
    };
    paint();
    repaint.current = paint;
    const observer = new MutationObserver(paint);
    observer.observe(element, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      for (const held of shown.values()) held.view.release();
    };
  }, [root]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the browser interaction in sync with the active editor view.
  useEffect(() => {
    const element = root;
    if (!element) return;
    const out = (event: PointerEvent) => {
      const from = (event.target as Element | null)?.closest<HTMLElement>(SIZED);
      const to = (event.relatedTarget as Element | null)?.closest?.(SIZED);
      if (from && !to && !from.classList.contains("is-resizing")) sizing(from, null);
    };
    /* The bar under the pointer answers it — and says which: the picture
       wears `is-sizing` (the arrow) and `is-sizing-left` or `-right` (that
       bar, lit). */
    const sizing = (token: HTMLElement, side: "left" | "right" | null) => {
      token.classList.toggle("is-sizing", side !== null);
      token.classList.toggle("is-sizing-left", side === "left");
      token.classList.toggle("is-sizing-right", side === "right");
    };
    const hover = (event: PointerEvent) => {
      const token = (event.target as Element | null)?.closest<HTMLElement>(SIZED);
      if (!token || token.classList.contains("is-resizing")) return;
      sizing(token, context.current.readOnly ? null : edgeAt(token, event.clientX));
    };
    const pressed = (event: MouseEvent): HTMLElement | null => {
      const target = event.target as Element | null;
      const mark = target?.closest(LINE_MARK);
      const token = mark
        ? mark.closest(".block")?.querySelector<HTMLElement>(`:scope > .block__content ${CARRIED}`)
        : target?.closest<HTMLElement>(CARRIED);
      return token &&
        token.closest(".blocks") === element &&
        event.button === 0 &&
        !context.current.readOnly
        ? token
        : null;
    };
    // A press on a picture or a link neither takes the caret nor starts a
    // selection.
    const hold = (event: MouseEvent) => {
      if (pressed(event)) event.preventDefault();
    };
    const press = (event: PointerEvent) => {
      const token = pressed(event);
      if (!token) return;
      const side = token.matches(SIZED) ? edgeAt(token, event.clientX) : null;
      if (!side) {
        carryFrom(token, event);
        return;
      }
      const sized = sizedOf(token);
      const column = token.closest<HTMLElement>(".block__editable");
      if (!sized || !column) return;
      event.preventDefault();
      event.stopPropagation();
      const startX = event.clientX;
      const startWidth = token.getBoundingClientRect().width;
      const { least, most } = bounds(sized, column.getBoundingClientRect().width);
      const pull = side === "right" ? 1 : -1;
      let next = startWidth;
      token.classList.add("is-resizing");
      sizing(token, side);
      const move = (moving: PointerEvent) => {
        next = Math.round(
          Math.min(most, Math.max(least, startWidth + pull * (moving.clientX - startX))),
        );
        token.style.width = `${next}px`;
      };
      const finish = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        token.classList.remove("is-resizing");
        sizing(token, null);
        if (Math.abs(next - startWidth) >= 1) context.current.resize(token, sized, next);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
    };
    const carryFrom = (token: HTMLElement, start: PointerEvent) => {
      const mention = mentionFromAttributes(
        (name) => token.getAttribute(`data-${name}`) ?? undefined,
      );
      if (!mention) return;
      // Neither the editor's selection nor its block moves start from it.
      start.stopPropagation();
      const moving = (event: PointerEvent) => {
        if (Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 4) return;
        stop();
        const box = token.getBoundingClientRect();
        carry(
          {
            root: element,
            grab: { x: start.clientX, y: start.clientY },
            // A sub-page's line waits faded whole: its mark with its name.
            carried: [
              token,
              ...(token
                .closest(".is-link-line")
                ?.querySelectorAll<HTMLElement>(".block__page-mark") ?? []),
            ],
            width: Math.min(mention.kind === "image" ? 160 : 280, box.width),
            draw: (copy) => {
              if (mention.kind === "image") {
                copy.classList.add("carry-copy--picture");
                copy.style.backgroundImage = token.style.backgroundImage;
                copy.style.aspectRatio = `${box.width} / ${box.height}`;
                return;
              }
              // A link is carried as it reads: its mark and its name; a card as
              // its title.
              copy.classList.add("carry-copy--link");
              if (mention.kind === "card")
                copy.textContent = token.getAttribute("data-label") ?? "";
              else copy.append(token.cloneNode(true));
            },
            spotAt: (x, y) => landingAt(element, x, y, true),
            land: (spot) => context.current.move(token, mention, spot),
          },
          event,
        );
      };
      const stop = () => {
        window.removeEventListener("pointermove", moving);
        window.removeEventListener("pointerup", stop);
        window.removeEventListener("pointercancel", stop);
      };
      window.addEventListener("pointermove", moving);
      window.addEventListener("pointerup", stop);
      window.addEventListener("pointercancel", stop);
    };
    element.addEventListener("pointermove", hover);
    element.addEventListener("pointerout", out);
    // Before the editor's own presses: a side bar is never the start of a
    // selection.
    element.addEventListener("pointerdown", press, true);
    element.addEventListener("mousedown", hold, true);
    return () => {
      element.removeEventListener("pointermove", hover);
      element.removeEventListener("pointerout", out);
      element.removeEventListener("pointerdown", press, true);
      element.removeEventListener("mousedown", hold, true);
    };
  }, [root]);
}
