import { useCallback, useEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import { sliceInlineContent } from "../../core/inline-content";
import type { InlineMarks } from "../../core/types";
import type { TypingResume } from "./inline-markdown";
import { inlineFromNodes } from "./rich-text";
import { caretOffset, nodeOffsets } from "./selection";

/* Inline code shows its backticks while the caret is in it or at either end,
   as Obsidian does, and each end is two places: inside the backtick, where
   what is typed is code, and outside it, where it is words. ← and → step
   across a backtick where they stand. Arriving from outside stops outside,
   from inside inside; a click stops on the side of the backtick it lands
   on; anything else — End, a line reached from above, a collapse — stops
   outside, so what is typed after code at the end of a line is words.

   A browser types into the code at its end whatever the DOM caret says, so
   what is typed at an end is given its side's marks once it is in
   (`resume`). Nor can its caret stand past a backtick drawn by CSS: outside,
   the backtick draws the caret (`.is-before`, `.is-after`). */

type Edge = "start" | "end";
type Side = "in" | "out";

/** Where the caret stands in inline code: `edge` at one of its ends. */
interface Stop {
  editable: HTMLElement;
  code: HTMLElement;
  start: number;
  offset: number;
  edge: Edge | null;
  side: Side;
}

/** How the caret came to where it is next. */
type Intent = "left" | "right" | "typed" | { x: number } | null;

/** The inline code a collapsed caret in one of `root`'s own blocks is in or
 *  at an end of, and where. */
function codeAtCaret(root: HTMLElement): Omit<Stop, "edge" | "side"> & { end: number } | null {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !selection.getRangeAt(0).collapsed) return null;
  const node = selection.anchorNode;
  const editable = (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>(".block__editable");
  // A code block is code throughout, with no marks to step out of.
  if (!editable || editable.tagName === "PRE" || editable.closest(".blocks") !== root) return null;
  const offset = caretOffset(editable);
  for (const code of editable.querySelectorAll<HTMLElement>("code")) {
    const { start, end } = nodeOffsets(editable, code);
    if (offset >= start && offset <= end) return { editable, code, start, end, offset };
  }
  return null;
}

/** The side of its backtick a click at `x` lands on. */
function sideOfClick(code: HTMLElement, edge: Edge, x: number): Side {
  const range = document.createRange();
  range.selectNodeContents(code);
  const rects = range.getClientRects();
  if (!rects.length) return "out";
  return edge === "end" ? (x > rects[rects.length - 1].right ? "out" : "in") : (x < rects[0].left ? "out" : "in");
}

/** `root`: the editor's own blocks. */
export function useCodeEdges(
  root: HTMLElement | null,
  resume: RefObject<(TypingResume & { blockId: string }) | null>,
) {
  const stop = useRef<Stop | null>(null);
  const intent = useRef<Intent>(null);

  const draw = useCallback((next: Stop | null) => {
    const was = stop.current;
    if (was && was.code !== next?.code) was.code.classList.remove("is-open", "is-before", "is-after");
    stop.current = next;
    if (!next) return;
    next.code.classList.add("is-open");
    next.code.classList.toggle("is-before", next.edge === "start" && next.side === "out");
    next.code.classList.toggle("is-after", next.edge === "end" && next.side === "out");
  }, []);

  /** The stop the caret is at now, keeping the side it had there — the
   *  block drawn again under it is still the same place. */
  const locate = useCallback((how: Intent): Stop | null => {
    const found = root ? codeAtCaret(root) : null;
    if (!found) return null;
    const { end, ...at } = found;
    const edge: Edge | null = at.offset === at.start ? "start" : at.offset === end ? "end" : null;
    if (!edge) return { ...at, edge, side: "in" };
    const was = stop.current;
    const same = was?.edge === edge && was.editable === at.editable;
    let side: Side;
    if (!how && same && was.offset === at.offset) side = was.side;
    // Typed: at the same end, the side it was on; reaching an end from inside
    // the code, inside. With no code under the caret before, a collapse has
    // just made it — the closing backtick typed — and the caret is past it.
    else if (how === "typed") side = same ? was.side : was ? "in" : "out";
    else if (how === "right") side = edge === "end" ? "in" : "out";
    else if (how === "left") side = edge === "start" ? "in" : "out";
    else if (how) side = sideOfClick(at.code, edge, how.x);
    else side = "out";
    return { ...at, edge, side };
  }, [root]);

  useEffect(() => {
    if (!root) return;
    const onSelectionChange = () => {
      const how = intent.current;
      intent.current = null;
      draw(locate(how));
    };
    const onPointerDown = (event: PointerEvent) => { intent.current = { x: event.clientX }; };
    // What is typed at an end takes the marks of the side the caret is on.
    const hold = () => {
      intent.current = "typed";
      const at = stop.current;
      const found = codeAtCaret(root);
      if (!at?.edge || !found || found.editable !== at.editable || found.offset !== at.offset) return;
      const blockId = found.editable.closest<HTMLElement>("[data-block-id]")?.dataset.blockId;
      if (!blockId) return;
      const content = inlineFromNodes(found.editable);
      const { code: _code, link: _link, ...words } = sliceInlineContent(content, found.start, found.start + 1)[0]?.marks ?? {};
      const marks: InlineMarks | undefined = at.side === "in" ? { ...words, code: true } : Object.keys(words).length ? words : undefined;
      resume.current = { blockId, at: found.offset, content, marks };
    };
    const onBeforeInput = (event: InputEvent) => { if (event.inputType === "insertText") hold(); };
    document.addEventListener("selectionchange", onSelectionChange);
    root.addEventListener("pointerdown", onPointerDown, true);
    root.addEventListener("beforeinput", onBeforeInput);
    root.addEventListener("compositionstart", hold);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      root.removeEventListener("pointerdown", onPointerDown, true);
      root.removeEventListener("beforeinput", onBeforeInput);
      root.removeEventListener("compositionstart", hold);
      draw(null);
    };
  }, [draw, locate, resume, root]);

  /** ← or → at an end of inline code: across its backtick, where the caret
   *  stands. True when that is what the key did. */
  const stepAcrossCode = useCallback((event: KeyboardEvent<HTMLElement>): boolean => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return false;
    if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
    const right = event.key === "ArrowRight";
    // A key held down comes again before the caret's last move is told.
    const at = locate(intent.current);
    if (at?.edge && at.editable === event.currentTarget) {
      const outward = at.edge === "end" ? right : !right;
      if (outward === (at.side === "in")) {
        event.preventDefault();
        intent.current = null;
        draw({ ...at, side: outward ? "out" : "in" });
        return true;
      }
    }
    intent.current = right ? "right" : "left";
    return false;
  }, [draw, locate]);

  return { stepAcrossCode };
}
