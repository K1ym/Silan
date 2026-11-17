import { useEffect, useState } from "react";
import type { Reading, WorkspaceDocument } from "../platform/workspace-document";
import { useWorkspace } from "./workspace-context";

/** Pages read beside the workspace's own for as long as a view shows them —
 *  a database's rows, a page opened by its link — `key` naming what is read
 *  (a new key, a new reading). Answers whether they have been read. */
export function useReading(key: string | null, open: (document: WorkspaceDocument) => Reading): boolean {
  const { document } = useWorkspace();
  const [read, setRead] = useState<string | null>(null);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [document, key]);
  return key !== null && read === key;
}
