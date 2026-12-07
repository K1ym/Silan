import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { SilanRevision, type SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type { SilanNoteHistoryEntry } from "@t3tools/contracts/silan/notes";
import type { HistoryPart, NotePage } from "@t3tools/notes/core/types";
import { DatabaseViews } from "@t3tools/notes/database/DatabaseViews";
import { DocumentEditor } from "@t3tools/notes/editor/DocumentEditor";
import { T, useGT } from "gt-react";
import { ClockIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { useContext, useEffect, useState } from "react";

import {
  reconstructHistorySnapshot,
  type HistoryRevisionRecord,
} from "../../silan/notes/silanDatabaseAndHistory.logic";
import { silan } from "../../state/silan";
import { waitForQuerySettled } from "../../state/waitForQuerySettled";
import { Button } from "../ui/button";
import { formatShortSilanMonthDay } from "./SilanConversation.logic";
import { SilanPaperCallout } from "./SilanPaper";

export function SilanNoteHistoryPreview({
  environmentId,
  pageId,
  entry,
  knownEntries,
  canRestore,
  onClose,
  onRestore,
}: {
  readonly environmentId: EnvironmentId;
  readonly pageId: SilanWorkObjectId;
  readonly entry: SilanNoteHistoryEntry;
  readonly knownEntries: readonly SilanNoteHistoryEntry[];
  readonly canRestore: boolean;
  readonly onClose: () => void;
  readonly onRestore: (snapshot: NotePage) => void;
}) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const requestKey = `${pageId}:${entry.revision}`;
  const [loaded, setLoaded] = useState<
    | { readonly key: string; readonly status: "error" }
    | { readonly key: string; readonly status: "ready"; readonly snapshot: NotePage }
    | null
  >(null);
  const state = loaded && loaded.key === requestKey ? loaded : ({ status: "loading" } as const);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch and reconstruct historical revision parts from the server when a version is selected.
  useEffect(() => {
    const controller = new AbortController();

    const loadRevisionParts = async (
      revision: SilanRevision,
    ): Promise<HistoryRevisionRecord | null> => {
      const collected: HistoryPart[] = [];
      let revEntry: SilanNoteHistoryEntry | null = null;
      let afterPart: number | undefined;
      for (let pageIndex = 0; pageIndex < 64; pageIndex += 1) {
        const result = await waitForQuerySettled({
          registry,
          atom: silan.notes.getHistory({
            environmentId,
            input: {
              objectId: pageId,
              revision,
              ...(afterPart === undefined ? {} : { afterPart }),
              limit: 8,
            },
          }),
          settle: (value) => value ?? undefined,
          signal: controller.signal,
        });
        if (!result) return null;
        revEntry = result.entry;
        collected.push(...result.parts);
        if (result.nextCursor === null) break;
        afterPart = result.nextCursor;
      }
      return revEntry ? { entry: revEntry, parts: collected } : null;
    };

    const loadAllEntriesUpToTarget = async (): Promise<readonly SilanNoteHistoryEntry[]> => {
      const byRev = new Map<number, SilanNoteHistoryEntry>();
      for (const item of knownEntries) byRev.set(item.revision, item);
      byRev.set(entry.revision, entry);

      // If revision 1 is missing from the initial history slice, page backwards to gather the chain.
      let earliest = Math.min(...byRev.keys());
      let guard = 0;
      while (earliest > 1 && guard < 32) {
        guard += 1;
        const page = await waitForQuerySettled({
          registry,
          atom: silan.notes.listHistory({
            environmentId,
            input: {
              objectId: pageId,
              before: SilanRevision.make(earliest),
              limit: 32,
            },
          }),
          settle: (value) => value ?? undefined,
          signal: controller.signal,
        });
        if (!page || page.entries.length === 0) break;
        for (const item of page.entries) byRev.set(item.revision, item);
        const nextEarliest = Math.min(...byRev.keys());
        if (nextEarliest >= earliest || page.nextCursor === null) break;
        earliest = nextEarliest;
      }

      return [...byRev.values()]
        .filter((item) => item.revision <= entry.revision)
        .toSorted((left, right) => left.revision - right.revision);
    };

    const run = async () => {
      const chain = await loadAllEntriesUpToTarget();
      if (controller.signal.aborted) return;

      const records: HistoryRevisionRecord[] = [];
      for (let offset = 0; offset < chain.length; offset += 4) {
        const batch = chain.slice(offset, offset + 4);
        const fetched = await Promise.all(batch.map((item) => loadRevisionParts(item.revision)));
        if (controller.signal.aborted) return;
        for (const record of fetched) {
          if (record) records.push(record);
        }
      }

      const snapshot = reconstructHistorySnapshot(records, entry.revision);
      if (controller.signal.aborted) return;
      if (!snapshot) {
        setLoaded({ key: requestKey, status: "error" });
        return;
      }
      setLoaded({ key: requestKey, status: "ready", snapshot });
    };

    void run().catch(() => {
      if (!controller.signal.aborted) setLoaded({ key: requestKey, status: "error" });
    });

    return () => controller.abort();
  }, [entry, environmentId, knownEntries, pageId, registry, requestKey]);

  const authorLabel = entry.author.actor === "silan" ? "Silan" : gt("You");

  return (
    <div
      className="mx-auto flex w-full max-w-235 flex-col gap-3 px-6 py-3"
      data-testid="silan-note-history-preview"
    >
      <SilanPaperCallout
        tone="ochre"
        role="status"
        actions={
          <div className="flex items-center gap-1.5">
            {canRestore && state.status === "ready" ? (
              <Button
                size="xs"
                variant="secondary"
                data-testid="silan-note-history-restore"
                onClick={() => onRestore(state.snapshot)}
              >
                <RotateCcwIcon className="size-3.5" strokeWidth={1.5} />
                <span>{gt("Restore", { $context: "silan notes restore" })}</span>
              </Button>
            ) : null}
            <Button
              size="xs"
              variant="outline"
              data-testid="silan-note-history-close"
              onClick={onClose}
            >
              <XIcon className="size-3.5" strokeWidth={1.5} />
              <span>{gt("Close")}</span>
            </Button>
          </div>
        }
      >
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <ClockIcon className="size-3.5 shrink-0" strokeWidth={1.5} />
          <span className="font-medium">
            {gt("Version history")} · v{entry.revision}
          </span>
          <span aria-hidden="true">·</span>
          <span>{authorLabel}</span>
          <span aria-hidden="true">·</span>
          <span data-silan-mono="" className="tabular-nums">
            {formatShortSilanMonthDay(entry.createdAt)}
          </span>
          <span className="rounded-sm bg-background/70 px-1.5 py-0.5 text-muted-foreground">
            {gt("Read only")}
          </span>
        </div>
      </SilanPaperCallout>

      {state.status === "loading" ? (
        <p role="status" className="py-12 text-center text-sm text-muted-foreground">
          <T>Loading notes…</T>
        </p>
      ) : state.status === "error" ? (
        <div className="flex flex-col items-center gap-2 py-12 text-center">
          <p className="text-sm text-muted-foreground">
            <T>Retry loading note</T>
          </p>
          <Button size="xs" variant="outline" onClick={onClose}>
            {gt("Close")}
          </Button>
        </div>
      ) : state.snapshot.kind === "database" ? (
        <div className="px-2">
          <h1 className="mb-3 text-2xl font-medium text-foreground">
            {state.snapshot.title || gt("Untitled")}
          </h1>
          <DatabaseViews databaseId={pageId} variant="page" readOnly />
        </div>
      ) : (
        <DocumentEditor
          key={`history:${pageId}:v${entry.revision}`}
          page={state.snapshot}
          contents={false}
          readOnly
        />
      )}
    </div>
  );
}
