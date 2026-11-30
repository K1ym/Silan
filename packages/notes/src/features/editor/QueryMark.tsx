/* oxlint-disable react/no-array-index-key, react/set-state-in-effect -- The overlay measures native selection and paints one rectangle per range fragment. */
import { useLayoutEffect, useState } from "react";
import { rangeRects } from "./selection.ts";

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function QueryMark({
  root,
  blockId,
  from,
  length,
}: {
  root: HTMLDivElement | null;
  blockId: string;
  from: number;
  length: number;
}) {
  const [boxes, setBoxes] = useState<Box[]>([]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the browser interaction in sync with the active editor view.
  useLayoutEffect(() => {
    if (!root) return;
    const origin = root.getBoundingClientRect();
    setBoxes(
      rangeRects(root, { blockId, offset: from }, { blockId, offset: from + length })
        .filter((rect) => rect.width > 0)
        .map((rect) => ({
          left: rect.left - origin.left,
          top: rect.top - origin.top,
          width: rect.width,
          height: rect.height,
        })),
    );
  }, [root, blockId, from, length]);

  if (!boxes.length) return null;
  return (
    <div className="query-mark" aria-hidden="true">
      {boxes.map((box, index) => (
        <div key={index} className="query-mark__box" style={box} />
      ))}
    </div>
  );
}
