import { useAtomValue } from "@effect/atom-react";
import type { SilanNotesEditor } from "@t3tools/client-runtime/state/silanNotes";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  SilanWorkObjectId,
  type SilanNoteBlockId,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { SilanListNoteBacklinksResult, SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { NotePage } from "@t3tools/notes/core/types";
import type { DocumentWikiLinkOptions } from "@t3tools/notes/editor/DocumentEditor";
import { newPageWrites } from "@t3tools/notes/model/actions";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";

import { cn } from "../../lib/utils";
import { silan } from "../../state/silan";
import { resolveWikiLinkCandidates, splitBacklinkExcerpt } from "./silanNoteBacklinks.logic";

const validWorkObjectId = Schema.is(SilanWorkObjectId);
const emptyBacklinksAtom = Atom.make<AsyncResult.AsyncResult<SilanListNoteBacklinksResult, Error>>(
  AsyncResult.success({ backlinks: [] }),
);

export function SilanNoteBacklinksFooter({
  environmentId,
  pageId,
  targetTitle,
  online,
  compact = false,
  onSelectBacklink,
}: {
  readonly environmentId: EnvironmentId;
  readonly pageId: SilanWorkObjectId;
  readonly targetTitle: string;
  readonly online: boolean;
  readonly compact?: boolean | undefined;
  readonly onSelectBacklink: (
    sourceObjectId: SilanWorkObjectId,
    sourceBlockId: SilanNoteBlockId,
  ) => void;
}) {
  const gt = useGT();
  const hasListBacklinks =
    "listBacklinks" in silan.notes && typeof silan.notes.listBacklinks === "function";
  const result = useAtomValue(
    online && hasListBacklinks
      ? silan.notes.listBacklinks({ environmentId, input: { objectId: pageId } })
      : emptyBacklinksAtom,
  );
  const backlinks = AsyncResult.isSuccess(result) ? result.value.backlinks : [];

  if (backlinks.length === 0) {
    return null;
  }

  const heading = gt("Mentioned in", { $context: "silan note backlinks heading" });
  const untitledLabel = gt("Untitled");

  return (
    <section className="mt-10" aria-label={heading} data-testid="silan-note-backlinks">
      <h3 className="mb-2 text-xs leading-4.5 font-normal text-muted-foreground">{heading}</h3>
      <div className="flex flex-col gap-0.5">
        {backlinks.map((item) => {
          const sourceTitle = item.sourceTitle.trim() || untitledLabel;
          const excerptSegments = splitBacklinkExcerpt(item.excerpt, targetTitle);
          return (
            <button
              key={`${item.sourceObjectId}:${item.sourceBlockId}`}
              type="button"
              data-testid="silan-note-backlink-row"
              data-backlink-source={item.sourceObjectId}
              data-backlink-block={item.sourceBlockId}
              onClick={() => onSelectBacklink(item.sourceObjectId, item.sourceBlockId)}
              className={cn(
                "-mx-2.5 flex w-[calc(100%+1.25rem)] cursor-pointer rounded-lg px-2.5 text-left transition-[background-color,transform] duration-120 ease-out outline-hidden hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset active:scale-[0.99] active:bg-silan-row-on",
                compact
                  ? "flex-col items-start gap-0.5 py-2"
                  : "flex-col items-start gap-0.5 py-2 sm:flex-row sm:items-baseline sm:gap-0 sm:py-1.75",
              )}
            >
              <span className="shrink-0 text-(--silan-type-body-size) leading-(--silan-type-body-lh) font-medium whitespace-nowrap text-foreground">
                {sourceTitle}
              </span>
              {item.excerpt ? (
                <>
                  <span
                    aria-hidden="true"
                    className={cn(
                      "mx-1.5 shrink-0 text-(--silan-type-body-size) leading-(--silan-type-body-lh) font-normal text-muted-foreground",
                      compact ? "hidden" : "hidden sm:inline",
                    )}
                  >
                    ·
                  </span>
                  <span
                    className={cn(
                      "min-w-0 font-normal text-muted-foreground",
                      compact
                        ? "line-clamp-2 w-full text-xs leading-4.75"
                        : "line-clamp-2 w-full text-xs leading-4.75 sm:flex-1 sm:truncate sm:text-(--silan-type-body-size) sm:leading-(--silan-type-body-lh)",
                    )}
                  >
                    {excerptSegments.map((segment) =>
                      segment.highlight ? (
                        <span key={segment.offset} className="text-foreground">
                          {segment.text}
                        </span>
                      ) : (
                        <span key={segment.offset}>{segment.text}</span>
                      ),
                    )}
                  </span>
                </>
              ) : null}
            </button>
          );
        })}
      </div>
    </section>
  );
}

export function useSilanWikiLinkOptions(input: {
  readonly environmentId: EnvironmentId;
  readonly editor: SilanNotesEditor;
  readonly pageId: string;
  readonly activeSpaceId: SilanSpaceId | null;
  readonly pages: Readonly<Record<string, NotePage>>;
  readonly summaries: ReadonlyMap<SilanWorkObjectId, SilanNotePage>;
  readonly pendingSpaces: ReadonlyMap<SilanWorkObjectId, SilanSpaceId | null>;
  readonly canWrite: boolean;
  readonly onOpenLinkedPage: (pageId: string, options: { readonly split: boolean }) => void;
}): DocumentWikiLinkOptions {
  const gt = useGT();
  const untitledLabel = gt("Untitled");
  const otherSpaceLabel = gt("Other", { $context: "silan note wikilink other space tag" });
  const createMetaLabel =
    input.activeSpaceId !== null
      ? gt("Current space", { $context: "silan note wikilink create current space" })
      : otherSpaceLabel;

  return {
    narrowed: true,
    resolveCandidates: (query) =>
      resolveWikiLinkCandidates({
        query,
        currentPageId: input.pageId,
        currentSpaceId: input.activeSpaceId,
        pages: input.pages,
        summaries: input.summaries,
        pendingSpaces: input.pendingSpaces,
        untitledLabel,
        otherSpaceLabel,
      }),
    createLinkedPage: (title) => {
      if (!input.canWrite) return null;
      const cleanTitle = title.trim();
      if (!cleanTitle) return null;
      const author = { id: input.environmentId, name: input.environmentId };
      const { id, mutations } = newPageWrites(
        input.editor.getState(),
        { kind: "document", parentId: null, block: false, title: cleanTitle },
        author,
      );
      input.editor.commit(mutations);
      if (input.activeSpaceId !== null && validWorkObjectId(id)) {
        input.editor.setPendingPageSpace(id, input.activeSpaceId);
      }
      return id;
    },
    onOpenLinkedPage: input.onOpenLinkedPage,
    labels: {
      menuAriaLabel: gt("Link to a note", { $context: "silan note wikilink menu label" }),
      emptyHint: gt("Type a note title to link", { $context: "silan note wikilink empty hint" }),
      createLabel: (title) =>
        gt("New “{title}”", { title, $context: "silan note wikilink create item" }),
      createMeta: createMetaLabel,
      missingFallbackLabel: gt("Deleted note", {
        $context: "silan note wikilink missing target fallback",
      }),
    },
  };
}
