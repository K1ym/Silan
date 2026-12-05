import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanNoteBlockId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import { useGT } from "gt-react";

import { useEnvironmentQuery } from "../../state/query";
import type { SilanMemoryNoteSourceRef } from "./silanHer.logic";
import { silanMemorySourceNoteQueryAtom } from "./silanHerQueries";

export function SilanMemoryNoteSource({
  environmentId,
  sourceNote,
  onOpenNote,
  trailingSeparator = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly sourceNote: SilanMemoryNoteSourceRef;
  readonly onOpenNote: (pageId: SilanWorkObjectId, blockId?: SilanNoteBlockId) => void;
  readonly trailingSeparator?: boolean;
}) {
  const gt = useGT();
  const noteQuery = useEnvironmentQuery(
    silanMemorySourceNoteQueryAtom({
      environmentId,
      input: {
        environmentId,
        objectId: sourceNote.objectId,
        ...(sourceNote.blockId !== undefined ? { blockId: sourceNote.blockId } : {}),
      },
    }),
  );

  const resolved = noteQuery.data;
  if (!resolved) return null;

  const title =
    resolved.title ??
    (resolved.available ? gt("Untitled", { $context: "silan memory note source untitled" }) : null);
  const label =
    title !== null
      ? gt("From “{title}”", { title, $context: "silan memory note source" })
      : gt("From a deleted note", { $context: "silan memory note source deleted" });

  return (
    <>
      {resolved.available ? (
        <button
          type="button"
          data-silan-memory-note-source="link"
          onClick={() => onOpenNote(sourceNote.objectId, sourceNote.blockId)}
          className="cursor-pointer text-start text-muted-foreground underline-offset-2 hover:text-primary hover:underline"
        >
          {label}
        </button>
      ) : (
        <span data-silan-memory-note-source="plain">{label}</span>
      )}
      {trailingSeparator ? <span aria-hidden="true">·</span> : null}
    </>
  );
}
