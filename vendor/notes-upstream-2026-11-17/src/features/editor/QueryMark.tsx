import { useLayoutEffect, useState } from "react";
import { rangeRects } from "./selection";

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * The `/query` a menu is open on, marked behind its words as Notion marks it:
 * a soft pill over the characters from `from` for `length`, drawn over the
 * editor's own blocks (`root`). Drawn again as the query grows, since each
 * character typed changes `length`.
 */
export function QueryMark({ root, blockId, from, length }: { root: HTMLDivElement | null; blockId: string; from: number; length: number }) {
  const [boxes, setBoxes] = useState<Box[]>([]);

  useLayoutEffect(() => {
    if (!root) return;
    const origin = root.getBoundingClientRect();
    setBoxes(rangeRects(root, { blockId, offset: from }, { blockId, offset: from + length })
      .filter((rect) => rect.width > 0)
      .map((rect) => ({ left: rect.left - origin.left, top: rect.top - origin.top, width: rect.width, height: rect.height })));
  }, [root, blockId, from, length]);

  if (!boxes.length) return null;
  return (
    <div className="query-mark" aria-hidden="true">
      {boxes.map((box, index) => <div key={index} className="query-mark__box" style={box} />)}
    </div>
  );
}
