import { ArrowUpRight } from "lucide-react";
import { pageName } from "../../core/block-tree.ts";
import { inlineReadableText, type DescribeMention } from "../../core/inline-content.ts";
import type { NotePage } from "../../core/types.ts";
import { MenuItem, MenuList } from "../../components/Menu.tsx";
import { Popover } from "../../components/Popover.tsx";
import type { AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import { pageGlyph } from "./block-registry.tsx";
import type { BlockReference } from "./mentions.ts";

/** The longest passage shown for one link. */
const PASSAGE_LIMIT = 120;

/** A page's backlinks — a block's too, a block being a page: each page that
 *  links to it, and the passage there that does. Choosing one opens it
 *  there. */
export function BlockBacklinks({
  anchor,
  name,
  references,
  pages,
  describe,
  onOpen,
  onClose,
}: {
  anchor: AnchorRect;
  /** What the block linked to is called. */
  name: string;
  references: readonly BlockReference[];
  pages: Record<string, NotePage>;
  describe: DescribeMention;
  onOpen(reference: BlockReference): void;
  onClose(): void;
}) {
  return (
    <Popover
      open
      anchor={anchor}
      placement="bottom-start"
      label="Backlinks"
      group="page-menu"
      onDismiss={onClose}
    >
      <MenuList label={`Backlinks to ${name}`} autoFocus className="block-backlinks">
        <div className="menu__section-title block-backlinks__title">
          {references.length} backlink{references.length === 1 ? "" : "s"} to {name}
        </div>
        {references.map((reference) => {
          const page = pages[reference.pageId];
          const paragraph = page?.block_tree.by_id[reference.paragraphId];
          if (!page || !paragraph) return null;
          const passage = inlineReadableText(paragraph.content, describe)
            .replace(/\s+/g, " ")
            .trim();
          return (
            <MenuItem
              key={`${reference.pageId}:${reference.paragraphId}`}
              icon={
                page.icon ? (
                  <span className="block-backlinks__icon">{page.icon}</span>
                ) : (
                  pageGlyph(page)
                )
              }
              label={pageName(page, describe)}
              description={
                passage.length > PASSAGE_LIMIT
                  ? `${passage.slice(0, PASSAGE_LIMIT - 1).trimEnd()}…`
                  : passage
              }
              onSelect={() => {
                onClose();
                onOpen(reference);
              }}
            />
          );
        })}
      </MenuList>
    </Popover>
  );
}

/** A block's backlinks where it stands: at its left, every page that links
 *  to it, by its name, one to a line, as links — pressed, that page opens at
 *  the line linking here. */
export function BacklinkNames({
  references,
  pages,
  describe,
  onOpen,
}: {
  references: readonly BlockReference[];
  pages: Record<string, NotePage>;
  describe: DescribeMention;
  onOpen(reference: BlockReference): void;
}) {
  // Each page once, at its first link.
  const byPage = references.filter(
    (reference, index) =>
      pages[reference.pageId] &&
      references.findIndex((other) => other.pageId === reference.pageId) === index,
  );
  if (!byPage.length) return null;
  return (
    <span className="backlink-names" contentEditable={false}>
      {byPage.map((reference) => {
        const name = pageName(pages[reference.pageId]!, describe);
        return (
          <button
            key={reference.pageId}
            type="button"
            className="backlink-names__page"
            tabIndex={-1}
            aria-label={`Linked from ${name}`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onOpen(reference)}
          >
            <ArrowUpRight size={12} aria-hidden="true" />
            <span className="backlink-names__label">{name}</span>
          </button>
        );
      })}
    </span>
  );
}
