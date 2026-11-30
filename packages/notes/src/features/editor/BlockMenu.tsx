/* oxlint-disable react/refs -- The block menu anchors submenus to native DOM triggers while retaining the text selection. */
import {
  ChevronRight,
  Columns3,
  Copy,
  CornerDownRight,
  CornerUpLeft,
  Database,
  Download,
  Group,
  Link,
  Palette,
  Replace,
  Rows3,
  Trash2,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { MenuDivider, MenuItem, MenuList } from "../../components/Menu.tsx";
import { Popover } from "../../components/Popover.tsx";
import { rectOf, type AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import { isFrame } from "../../core/block-tree.ts";
import { normalizeSimpleTable } from "../../core/simple-table.ts";
import type { Block, BlockKind, ContentColor } from "../../core/types.ts";
import { blockDefinition } from "./block-registry.tsx";
import { ColorMenu, Swatch } from "./ColorMenu.tsx";
import { COLOR_NAMES } from "../../../schema.ts";
import { capitalized } from "../../core/title.ts";
import { imeComposing } from "../../core/keyboard.ts";
import { clockTime, dayName } from "../../core/when.ts";

const TURN_INTO: BlockKind[] = [
  "text",
  "heading1",
  "heading2",
  "heading3",
  "todo",
  "bullet",
  "numbered",
  "quote",
  "callout",
  "code",
  "divider",
];

/** One thing the menu does, as its search finds it. */
interface Action {
  key: string;
  icon: ReactNode;
  label: string;
  hint?: string | undefined;
  tone?: "danger" | undefined;
  selected?: boolean | undefined;
  run(): void;
}

/** What the menu's foot says of the paragraphs: who wrote one last and when,
 *  and how many words they hold. */
export interface BlockMenuFooter {
  edited?: { at: string; by: string | null } | undefined;
  words: number;
}

export function BlockMenu({
  anchor,
  blocks,
  onClose,
  onDelete,
  onDuplicate,
  onTurnInto,
  onColor,
  onMoveTo,
  onMakeBlock,
  onReplace,
  onDownload,
  onTurnIntoDatabase,
  onTableHeader,
  onCopyLink,
  footer,
}: {
  anchor: AnchorRect;
  blocks: Block[];
  onClose(): void;
  onDelete(): void;
  onDuplicate(): void;
  onTurnInto(kind: BlockKind): void;
  onColor(color: ContentColor | undefined): void;
  onMoveTo(): void;
  /** Gathers the paragraphs into a group. */
  onMakeBlock(): void;
  onReplace(): void;
  onDownload(): void;
  /** A list's lines, or a table, turned into a database — offered only when
   *  they can be. */
  onTurnIntoDatabase?: (() => void) | undefined;
  /** A table's header row or column switched, as Notion's table menu does. */
  onTableHeader?: ((block: Block, which: "header_row" | "header_column") => void) | undefined;
  /** Copies a link that lands on the paragraph — offered for one. */
  onCopyLink?: (() => void) | undefined;
  footer?: BlockMenuFooter | undefined;
}) {
  const turnRef = useRef<HTMLButtonElement | null>(null);
  const colorRef = useRef<HTMLButtonElement | null>(null);
  const [turnOpen, setTurnOpen] = useState(false);
  const [colorOpen, setColorOpen] = useState(false);
  const colors = new Set(blocks.map((block) => block.color));
  const color = colors.size === 1 ? blocks[0]?.color : undefined;
  // A group is a whole block, not a line in a colour or a costume.
  const colorable = blocks.some((block) => block.kind !== "divider" && !isFrame(block.kind));
  const several = blocks.length > 1;
  const kinds = new Set(blocks.map((block) => block.kind));
  const kind = kinds.size === 1 ? blocks[0]?.kind : undefined;
  // A child page or a database is not text in a different costume: turning
  // its block into a heading would leave the page it points at orphaned. An
  // image or a file is its bytes, not words, either.
  const convertible = blocks.some(
    (block) => !isFrame(block.kind) && block.kind !== "table" && block.kind !== "file",
  );
  const media = !several && blocks[0] && blocks[0].kind === "file" ? blocks[0] : undefined;
  const table = !several && blocks[0]?.kind === "table" ? blocks[0] : undefined;
  const headers = table ? normalizeSimpleTable(table.table) : undefined;
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();

  const act = (run: () => void) => () => {
    onClose();
    run();
  };
  const actions: Action[] = [
    ...(table && headers && onTableHeader
      ? [
          {
            key: "header-row",
            icon: <Rows3 size={16} />,
            label: "Header row",
            selected: headers.header_row,
            run: act(() => onTableHeader(table, "header_row")),
          },
          {
            key: "header-column",
            icon: <Columns3 size={16} />,
            label: "Header column",
            selected: headers.header_column,
            run: act(() => onTableHeader(table, "header_column")),
          },
        ]
      : []),
    {
      key: "delete",
      icon: <Trash2 size={16} />,
      label: "Delete",
      hint: "Del",
      tone: "danger" as const,
      run: act(onDelete),
    },
    {
      key: "duplicate",
      icon: <Copy size={16} />,
      label: "Duplicate",
      hint: "⌘D",
      run: act(onDuplicate),
    },
    {
      key: "move",
      icon: <CornerDownRight size={16} />,
      label: "Move to",
      hint: "⌘⇧P",
      run: act(onMoveTo),
    },
    { key: "group", icon: <Group size={16} />, label: "Group", run: act(onMakeBlock) },
    ...(onCopyLink
      ? [
          {
            key: "link",
            icon: <Link size={16} />,
            label: "Copy link to block",
            run: act(onCopyLink),
          },
        ]
      : []),
    ...(media
      ? [{ key: "replace", icon: <Replace size={16} />, label: "Replace", run: act(onReplace) }]
      : []),
    ...(media?.file
      ? [{ key: "download", icon: <Download size={16} />, label: "Download", run: act(onDownload) }]
      : []),
    ...(onTurnIntoDatabase
      ? [
          {
            key: "database",
            icon: <Database size={16} />,
            label: "Turn into database",
            run: act(onTurnIntoDatabase),
          },
        ]
      : []),
  ];
  const turnActions: Action[] = convertible
    ? TURN_INTO.map((option) => {
        const definition = blockDefinition(option);
        const Icon = definition.icon;
        return {
          key: `turn-${option}`,
          icon: <Icon size={16} />,
          label: definition.label,
          selected: option === kind,
          run: act(() => onTurnInto(option)),
        };
      })
    : [];
  const colorActions: Action[] = colorable
    ? [
        {
          key: "color-default",
          icon: <Swatch />,
          label: "Default",
          selected: !color,
          run: act(() => onColor(undefined)),
        },
        ...COLOR_NAMES.map((name) => ({
          key: `color-${name}`,
          icon: <Swatch color={name} />,
          label: capitalized(name),
          selected: color === name,
          run: act(() => onColor(name)),
        })),
        ...COLOR_NAMES.map((name) => ({
          key: `color-${name}-background`,
          icon: <Swatch color={`${name}_background`} />,
          label: `${capitalized(name)} background`,
          selected: color === `${name}_background`,
          run: act(() => onColor(`${name}_background`)),
        })),
      ]
    : [];
  // Words are matched from their start, as Notion's search matches them:
  // "red" finds Red, never Numbered.
  const found = (list: Action[], section = "") =>
    list.filter((action) => ` ${section} ${action.label}`.toLowerCase().includes(` ${needle}`));
  const item = (action: Action) => (
    <MenuItem
      key={action.key}
      icon={action.icon}
      label={action.label}
      hint={action.hint}
      tone={action.tone}
      selected={action.selected}
      onSelect={action.run}
    />
  );
  const results = needle
    ? [
        { title: "", list: found(actions) },
        { title: "Turn into", list: found(turnActions, "turn into") },
        { title: "Color", list: found(colorActions, "color") },
      ].filter((group) => group.list.length)
    : [];
  const edited = footer?.edited;

  return (
    <>
      <Popover
        open
        anchor={anchor}
        placement="bottom-start"
        label="Paragraph actions"
        group="block-menu"
        onDismiss={onClose}
      >
        <MenuList label="Paragraph actions" resetKey={needle}>
          <input
            autoFocus
            className="menu__search"
            value={query}
            placeholder="Search actions…"
            aria-label="Search actions"
            onChange={(event) => {
              setQuery(event.target.value);
              setTurnOpen(false);
              setColorOpen(false);
            }}
            onKeyDown={(event) => {
              if (imeComposing(event)) event.stopPropagation();
            }}
          />
          {needle ? (
            results.length ? (
              results.map((group) => (
                <div key={group.title || "actions"}>
                  {group.title ? <div className="menu__section-title">{group.title}</div> : null}
                  {group.list.map(item)}
                </div>
              ))
            ) : (
              <p className="menu__empty">No actions</p>
            )
          ) : (
            <>
              {several ? (
                <div className="menu__section-title">{blocks.length} paragraphs</div>
              ) : null}
              {/* A table's own switches first, as at the top of Notion's. */}
              {table && headers && onTableHeader ? (
                <>
                  <MenuItem
                    icon={<Rows3 size={16} />}
                    label="Header row"
                    selected={headers.header_row}
                    onSelect={() => {
                      onClose();
                      onTableHeader(table, "header_row");
                    }}
                  />
                  <MenuItem
                    icon={<Columns3 size={16} />}
                    label="Header column"
                    selected={headers.header_column}
                    onSelect={() => {
                      onClose();
                      onTableHeader(table, "header_column");
                    }}
                  />
                  <MenuDivider />
                </>
              ) : null}
              <MenuItem
                icon={<Trash2 size={16} />}
                label="Delete"
                hint="Del"
                tone="danger"
                onSelect={() => {
                  onClose();
                  onDelete();
                }}
              />
              <MenuItem
                icon={<Copy size={16} />}
                label="Duplicate"
                hint="⌘D"
                onSelect={() => {
                  onClose();
                  onDuplicate();
                }}
              />
              <MenuItem
                icon={<CornerDownRight size={16} />}
                label="Move to"
                hint="⌘⇧P"
                onSelect={() => {
                  onClose();
                  onMoveTo();
                }}
              />
              <MenuItem
                icon={<Group size={16} />}
                label="Group"
                onSelect={() => {
                  onClose();
                  onMakeBlock();
                }}
              />
              {onCopyLink ? (
                <MenuItem
                  icon={<Link size={16} />}
                  label="Copy link to block"
                  onSelect={() => {
                    onClose();
                    onCopyLink();
                  }}
                />
              ) : null}
              {media ? (
                <MenuItem
                  icon={<Replace size={16} />}
                  label="Replace"
                  onSelect={() => {
                    onClose();
                    onReplace();
                  }}
                />
              ) : null}
              {media?.file ? (
                <MenuItem
                  icon={<Download size={16} />}
                  label="Download"
                  onSelect={() => {
                    onClose();
                    onDownload();
                  }}
                />
              ) : null}
              {convertible || colorable || onTurnIntoDatabase ? <MenuDivider /> : null}
              {convertible ? (
                <button
                  type="button"
                  ref={turnRef}
                  data-menu-item
                  role="menuitem"
                  className={`menu__item ${turnOpen ? "is-active" : ""}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    setColorOpen(false);
                    setTurnOpen((open) => !open);
                  }}
                >
                  <span className="menu__icon">
                    <CornerUpLeft size={16} />
                  </span>
                  <span className="menu__copy">
                    <span className="menu__label">Turn into</span>
                  </span>
                  <span className="menu__hint">
                    <ChevronRight size={14} />
                  </span>
                </button>
              ) : null}
              {/* Lines of a list, or a table: into a database, beside the kinds
              they can turn into (features/database/convert.ts). */}
              {onTurnIntoDatabase ? (
                <MenuItem
                  icon={<Database size={16} />}
                  label="Turn into database"
                  onSelect={() => {
                    onClose();
                    onTurnIntoDatabase();
                  }}
                />
              ) : null}
              {colorable ? (
                <button
                  type="button"
                  ref={colorRef}
                  data-menu-item
                  role="menuitem"
                  className={`menu__item ${colorOpen ? "is-active" : ""}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    setTurnOpen(false);
                    setColorOpen((open) => !open);
                  }}
                >
                  <span className="menu__icon">
                    <Palette size={16} />
                  </span>
                  <span className="menu__copy">
                    <span className="menu__label">Color</span>
                  </span>
                  <span className="menu__hint">
                    <ChevronRight size={14} />
                  </span>
                </button>
              ) : null}
              {footer ? (
                <>
                  <MenuDivider />
                  <div className="block-menu__foot">
                    {edited?.by ? <div>Edited by {edited.by}</div> : null}
                    {edited ? (
                      <div>
                        {dayName(edited.at)} at {clockTime(edited.at)}
                      </div>
                    ) : null}
                    <div>{footer.words === 1 ? "1 word" : `${footer.words} words`}</div>
                  </div>
                </>
              ) : null}
            </>
          )}
        </MenuList>
      </Popover>

      <Popover
        open={colorOpen}
        anchor={colorRef.current ? rectOf(colorRef.current) : null}
        placement="right-start"
        label="Color"
        group="block-menu"
        onDismiss={() => setColorOpen(false)}
      >
        <ColorMenu
          current={color}
          onPick={(next) => {
            setColorOpen(false);
            onClose();
            onColor(next);
          }}
        />
      </Popover>

      <Popover
        open={turnOpen}
        anchor={turnRef.current ? rectOf(turnRef.current) : null}
        placement="right-start"
        label="Turn into"
        group="block-menu"
        onDismiss={() => setTurnOpen(false)}
      >
        <MenuList label="Turn into" autoFocus>
          {TURN_INTO.map((option) => {
            const definition = blockDefinition(option);
            const Icon = definition.icon;
            return (
              <MenuItem
                key={option}
                icon={<Icon size={16} />}
                label={definition.label}
                selected={option === kind}
                onSelect={() => {
                  setTurnOpen(false);
                  onClose();
                  onTurnInto(option);
                }}
              />
            );
          })}
        </MenuList>
      </Popover>
    </>
  );
}
