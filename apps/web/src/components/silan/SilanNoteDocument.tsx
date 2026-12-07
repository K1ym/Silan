import type { EnvironmentId } from "@t3tools/contracts";
import {
  SilanWorkObjectId,
  type SilanConversationId,
  type SilanNoteBlockId,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import { useWorkspace } from "@t3tools/notes/app/workspace-context";
import { pageName } from "@t3tools/notes/core/block-tree";
import type { NotePage } from "@t3tools/notes/core/types";
import { DatabaseViews } from "@t3tools/notes/database/DatabaseViews";
import { DatabaseRowProperties } from "@t3tools/notes/database/RowProperties";
import { DocumentEditor } from "@t3tools/notes/editor/DocumentEditor";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { CheckIcon, Table2Icon } from "lucide-react";
import type { RefObject } from "react";

import { SilanNoteAuthorshipLayer } from "../../silan/notes/SilanNoteAuthorshipLayer";
import {
  SilanNoteBacklinksFooter,
  useSilanWikiLinkOptions,
} from "../../silan/notes/SilanNoteBacklinksFooter";
import { SilanSelectionActions } from "../../silan/notes/SilanSelectionActions";
import type {
  resolveSilanNoteAuthorship,
  SilanNoteBlockAuthorRecord,
  SilanNotesSpaceDescriptor,
} from "../../silan/notes/silanNotes.logic";
import { deleteSilanAuthoredBlockWithUndo } from "../../silan/notes/silanNotesGuards";
import { useSilanNoteFocus } from "../../silan/notes/silanNotesBlockFocus";
import { SilanSpaceSeal } from "../../silan/spaces/SilanSpaceSeal";
import type { silan } from "../../state/silan";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { formatShortSilanMonthDay } from "./SilanConversation.logic";

const validId = Schema.is(SilanWorkObjectId);

function formatUpdatedMeta(iso: string | undefined, gt: ReturnType<typeof useGT>): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  return sameDay
    ? gt("Updated today {time}", {
        time: `${hh}:${mm}`,
        $context: "silan note meta updated today",
      })
    : gt("Updated {date} {time}", {
        date: formatShortSilanMonthDay(iso),
        time: `${hh}:${mm}`,
        $context: "silan note meta updated date",
      });
}

export function NoteDocumentWithCoEditing({
  page,
  pageSummary,
  focusBlockId,
  activeSpace,
  activeSpaceId,
  spaces,
  pages,
  summaries,
  pendingSpaces,
  editor,
  online,
  canWrite,
  isSidePanel,
  isArchivedPreview,
  otherLabel,
  canMoveSpace,
  readOnly,
  viewportRef,
  blockAuthors,
  authorshipByBlockId,
  activeReviewBlockId,
  sourceTopicTitle,
  activeConversationId,
  environmentId,
  canEditPage,
  onBlockCollapseChange,
  onMoveToSpace,
  onClearActiveReviewBlock,
  onKeepBlock,
  onAskSilan,
  onOpenLinkedPage,
  onSelectBacklink,
}: {
  readonly page: NotePage;
  readonly pageSummary: SilanNotePage | undefined;
  readonly focusBlockId?: SilanNoteBlockId | undefined;
  readonly activeSpace: SilanNotesSpaceDescriptor | null;
  readonly activeSpaceId: SilanSpaceId | null;
  readonly spaces: readonly SilanNotesSpaceDescriptor[];
  readonly pages: Readonly<Record<string, NotePage>>;
  readonly summaries: ReadonlyMap<SilanWorkObjectId, SilanNotePage>;
  readonly pendingSpaces: ReadonlyMap<SilanWorkObjectId, SilanSpaceId | null>;
  readonly editor: ReturnType<typeof silan.notes.editor>;
  readonly online: boolean;
  readonly canWrite: boolean;
  readonly isSidePanel: boolean;
  readonly isArchivedPreview: boolean;
  readonly otherLabel: string;
  readonly canMoveSpace: boolean;
  readonly readOnly: boolean;
  readonly viewportRef: RefObject<HTMLDivElement | null>;
  readonly blockAuthors: ReadonlyMap<string, SilanNoteBlockAuthorRecord> | undefined;
  readonly authorshipByBlockId: ReturnType<typeof resolveSilanNoteAuthorship>["byBlockId"];
  readonly activeReviewBlockId: string | null;
  readonly sourceTopicTitle: string | null;
  readonly activeConversationId: SilanConversationId | undefined;
  readonly environmentId: EnvironmentId;
  readonly canEditPage: (pageId: string) => boolean;
  readonly onBlockCollapseChange: (blockId: string, collapsing: boolean) => void;
  readonly onMoveToSpace: (spaceId: SilanSpaceId | null) => void;
  readonly onClearActiveReviewBlock: () => void;
  readonly onKeepBlock: (blockId: string, revision: number) => void;
  readonly onAskSilan: (blockIds: readonly string[], promptText?: string) => void;
  readonly onOpenLinkedPage: (pageId: string, options: { readonly split: boolean }) => void;
  readonly onSelectBacklink: (
    sourceObjectId: SilanWorkObjectId,
    sourceBlockId: SilanNoteBlockId,
  ) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { applyBlockMutations, updatePage } = useWorkspace();
  const updatedText = formatUpdatedMeta(pageSummary?.updatedAt ?? page.updated_at, gt);
  const wikiLinks = useSilanWikiLinkOptions({
    environmentId,
    editor,
    pageId: page.id,
    activeSpaceId,
    pages,
    summaries,
    pendingSpaces,
    canWrite,
    onOpenLinkedPage,
  });

  useSilanNoteFocus({ viewportRef, page, readOnly, focusBlockId });

  const handleRevertBlock = (blockId: string) => {
    if (readOnly) return;
    deleteSilanAuthoredBlockWithUndo({
      environmentId,
      page,
      blockId,
      blockAuthor: blockAuthors?.get(blockId),
      viewportElement: viewportRef.current,
      canEditPage,
      applyBlockMutations,
      onCollapseChange: onBlockCollapseChange,
    });
  };

  const spaceChipBody = activeSpace ? (
    <>
      <SilanSpaceSeal space={activeSpace} size="2xs" />
      <span className="truncate">
        {gt("Space · {space}", {
          space: activeSpace.title,
          $context: "silan note meta space badge",
        })}
      </span>
    </>
  ) : (
    <span>
      {gt("Other · Not in any space", {
        $context: "silan note meta unfiled badge",
      })}
    </span>
  );

  const metaRow = (
    <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      {updatedText ? (
        <>
          <span>{updatedText}</span>
          <span aria-hidden="true">·</span>
        </>
      ) : null}
      {canMoveSpace && spaces.length > 0 ? (
        <Menu>
          <MenuTrigger
            render={
              <button
                type="button"
                data-testid="silan-note-space-chip"
                className="inline-flex h-6 max-w-64 cursor-pointer items-center gap-1.5 rounded-md bg-silan-mist px-2.25 text-xs text-muted-foreground outline-hidden hover:bg-silan-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              />
            }
          >
            {spaceChipBody}
          </MenuTrigger>
          <MenuPopup align="start">
            <MenuGroup>
              <MenuGroupLabel>
                {gt("Spaces", { $context: "silan notes spaces group" })}
              </MenuGroupLabel>
              {spaces.map((space) => (
                <MenuItem key={space.id} onClick={() => onMoveToSpace(space.id)}>
                  <SilanSpaceSeal space={space} size="xs" />
                  <span className="truncate">{space.title}</span>
                  {activeSpace?.id === space.id ? (
                    <CheckIcon className="ms-auto size-3.5 text-primary" />
                  ) : null}
                </MenuItem>
              ))}
            </MenuGroup>
            <MenuSeparator />
            <MenuItem onClick={() => onMoveToSpace(null)}>
              <span className="truncate">{otherLabel}</span>
              {activeSpace === null ? (
                <CheckIcon className="ms-auto size-3.5 text-primary" />
              ) : null}
            </MenuItem>
          </MenuPopup>
        </Menu>
      ) : (
        <span
          data-testid="silan-note-space-chip"
          className="inline-flex h-6 max-w-64 items-center gap-1.5 rounded-md bg-silan-mist px-2.25 text-xs text-muted-foreground"
        >
          {spaceChipBody}
        </span>
      )}
      {pageSummary?.readOnly ? (
        <span className="rounded-sm bg-muted px-1.5 py-0.5 text-muted-foreground">
          {gt("Read only")}
        </span>
      ) : null}
    </div>
  );

  if (page.kind === "database") {
    return (
      <div
        className="mx-auto flex w-full flex-col px-6 pt-8 pb-16 sm:px-10"
        data-testid="silan-note-database-page"
        data-page-id={page.id}
      >
        <div className="mb-2 flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground"
          >
            {page.icon || <Table2Icon className="size-5" strokeWidth={1.5} />}
          </span>
          <input
            type="text"
            data-silan-note-title=""
            className="w-full min-w-0 flex-1 border-0 bg-transparent text-2xl leading-tight font-medium text-foreground outline-hidden placeholder:text-muted-foreground/50"
            value={page.title}
            placeholder={gt("Untitled")}
            aria-label={gt("Database")}
            readOnly={readOnly}
            onChange={(event) => {
              if (!readOnly) updatePage(page.id, { title: event.target.value });
            }}
          />
        </div>
        {metaRow}
        <DatabaseViews databaseId={page.id} variant="page" readOnly={readOnly} />
      </div>
    );
  }

  return (
    <>
      <DocumentEditor
        key={page.id}
        page={page}
        contents={false}
        readOnly={readOnly}
        properties={
          <>
            {metaRow}
            <DatabaseRowProperties pageId={page.id} readOnly={readOnly} />
          </>
        }
        renderSelectionToolbar={(fmt, acts) => (
          <SilanSelectionActions
            page={page}
            state={fmt}
            actions={acts}
            environmentId={environmentId}
            objectId={page.id as SilanWorkObjectId}
            revision={pageSummary?.revision}
            onAskSilan={(blockIds, promptText) => onAskSilan(blockIds, promptText)}
          />
        )}
        wikiLinks={wikiLinks}
        footer={
          !isArchivedPreview && validId(page.id) ? (
            <SilanNoteBacklinksFooter
              environmentId={environmentId}
              pageId={page.id}
              targetTitle={pageName(page)}
              online={online}
              compact={isSidePanel}
              onSelectBacklink={onSelectBacklink}
            />
          ) : null
        }
      />
      <SilanNoteAuthorshipLayer
        viewportRef={viewportRef}
        authorshipByBlockId={authorshipByBlockId}
        activeReviewBlockId={activeReviewBlockId}
        sourceTopicTitle={sourceTopicTitle}
        onClearActiveReviewBlock={onClearActiveReviewBlock}
        onKeepBlock={onKeepBlock}
        onRevertBlock={handleRevertBlock}
        onOpenSourceTopic={
          activeConversationId
            ? () => {
                void navigate({
                  to: "/silan",
                  search: { environmentId, conversationId: activeConversationId },
                });
              }
            : undefined
        }
      />
    </>
  );
}
