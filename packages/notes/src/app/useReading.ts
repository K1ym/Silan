/* oxlint-disable react/exhaustive-effect-dependencies -- The request key identifies which referenced page is open. */
import { useEffect, useState } from "react";
import type { Reading, WorkspaceDocument } from "../platform/workspace-document.ts";
import { useWorkspace } from "./workspace-context.tsx";

/** Pages read beside the workspace's own for as long as a view shows them —
 *  a database's rows, a page opened by its link — `key` naming what is read
 *  (a new key, a new reading). Answers whether they have been read. */
export function useReading(
  key: string | null,
  open: (document: WorkspaceDocument) => Reading,
): boolean {
  const { document } = useWorkspace();
  const [read, setRead] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hold the referenced pages open while the view needs their content.
  useEffect(() => {
    if (!document || !key) return undefined;
    const reading = open(document);
    let current = true;
    void reading.ready.then(() => {
      if (current) setRead(key);
    });
    return () => {
      current = false;
      reading.release();
    };
    // `key` names everything `open` reads.
  }, [document, key]);
  return key !== null && read === key;
}
