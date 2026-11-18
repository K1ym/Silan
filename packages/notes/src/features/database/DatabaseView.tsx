/* oxlint-disable react/exhaustive-effect-dependencies, react/immutability, react/memo-dependencies, react/no-array-index-key, react/purity, react/refs, react/set-state-in-effect -- The ported database views measure native drag lanes and preserve their event handlers across renders. */
// @effect-diagnostics globalDate:off globalTimers:off -- Browser editor events use native dates and timers.
import {
  ArrowDown,
  ArrowDownAZ,
  ArrowDownUp,
  ArrowUp,
  ArrowUpRight,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Columns3,
  Copy,
  EyeOff,
  FileText,
  Filter,
  GripVertical,
  LayoutGrid,
  LayoutList,
  List,
  MoreHorizontal,
  Maximize2,
  Minimize2,
  Minus,
  PanelTop,
  Pencil,
  Plus,
  Search,
  SlidersHorizontal,
  Table,
  Table2,
  Trash2,
  X,
} from "lucide-react";
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Avatar } from "../../components/Avatar.tsx";
import { MenuDivider, MenuItem, MenuList } from "../../components/Menu.tsx";
import { Popover } from "../../components/Popover.tsx";
import { Tooltip } from "../../components/Tooltip.tsx";
import { imeComposing } from "../../core/keyboard.ts";
import { pointRect, rectOf, type AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import { pagePreview } from "../../core/block-tree.ts";
import { createId } from "../../core/ids.ts";
import { isoDate } from "../../core/inline-content.ts";
import { pageTitleContent, titleFields } from "../../core/title.ts";
import type {
  DatabaseConfig,
  DatabaseProperty,
  DatabaseView as View,
  DatabaseViewKind,
  InlineContent,
  NotePage,
  OptionColor,
  PropertyType,
  PropertyValue,
  ViewSort,
} from "../../core/types.ts";
import { useWorkspace, type PagePatch } from "../../app/workspace-context.tsx";
import { useReading } from "../../app/useReading.ts";
import { useUi } from "../../app/ui-context.tsx";
import {
  activeView,
  addStatusOption,
  boardProperty,
  calendarProperty,
  cardPreview,
  cardProperties,
  changePropertyType,
  changeViewKind,
  clampColumnWidth,
  COLUMN_WIDTH,
  columnWidth,
  columnWraps,
  copiedColumn,
  createView,
  databaseRows,
  duplicateProperty,
  duplicateView,
  filterable as canFilterBy,
  groupableProperties,
  insertProperty,
  moveProperty,
  localeWeekStart,
  monthGrid,
  moveStatusOption,
  PROPERTY_LABELS,
  PROPERTY_TYPES,
  propertyName,
  propertyOptions,
  propertyValue,
  propertyValues,
  recolorStatusOption,
  removeProperty,
  removeStatusOption,
  removeView,
  renameProperty,
  renameStatusOption,
  rowImages,
  rowValues,
  setDefaultStatus,
  setPropertyIcon,
  sortable,
  sortByColumn,
  TITLE_COLUMN,
  titleName,
  toggleCardProperty,
  valueText,
  viewKindLabel,
  viewRows,
  viewRowsAfter,
  viewSorts,
  withColumnWidth,
  withColumnWrap,
  withOption,
  recolorOption,
  withSorts,
  withView,
  LOAD_LIMITS,
  loadLimit,
  reorderedRows,
  type RowWrite,
} from "./database-model.ts";
import { trashWrites } from "../../app/page-rows.ts";
import { pagePatchWrites } from "../../model/actions.ts";
import type { WorkspaceMutation } from "../../platform/workspace-document.ts";
import {
  formatDay,
  ISO_DAY,
  OptionTag,
  PropertyEditor,
  PropertyIcon,
  shownText,
  TitleIcon,
  TypeIcon,
} from "./properties.tsx";
import { PropertyMenu } from "./PropertyMenu.tsx";
import { useTableKeys } from "./useTableKeys.ts";
import { useRovingFocus } from "../../hooks/useRovingFocus.ts";
import type { StatusEditing } from "./StatusOptions.tsx";
import { SortPanel, type SortColumn } from "./SortPanel.tsx";
import * as columnIcons from "./property-icons.tsx";
import { provideIcons } from "./property-icon-store.ts";
import { CardImage, ImageStrip, useHomedImages } from "./ImageProperty.tsx";
import { databaseConvertible, databaseToBlocks } from "./convert.ts";
import { ordersBetween } from "../editor/editor-commands.ts";
import { linkedWordsAt, NameWords, TitleField } from "../editor/TitleField.tsx";
import { followHref } from "../editor/RichField.tsx";
import { offsetNearPoint, selectBetween } from "../editor/selection.ts";
import { bareRows, spaceOfPage } from "../../core/page-tree.ts";
import { pageCover } from "../editor/page-decoration.ts";
import { CoverImage, useHomedCovers } from "../editor/CoverImage.tsx";
import type { CardPreview } from "./database-model.ts";
import { sameItems, usePage, useWorkspaceState } from "../../app/workspace-store.ts";
import { VIEW_KINDS } from "../../../schema.ts";

// The marks columns can wear come with the database, drawn from its first table.
provideIcons(columnIcons);

export function ViewIcon({
  kind,
  size = 15,
}: {
  kind: DatabaseViewKind;
  size?: number | undefined;
}) {
  if (kind === "board") return <Columns3 size={size} />;
  if (kind === "list") return <LayoutList size={size} />;
  if (kind === "gallery") return <LayoutGrid size={size} />;
  if (kind === "calendar") return <CalendarDays size={size} />;
  return <Table2 size={size} />;
}

/** A row's set values, small, for the layouts that cannot give every property
 *  a column. Only what was actually set: a list where every row repeats "Not
 *  started" is a list of the same word. */
function RowChips({
  row,
  properties,
  exclude,
  limit,
}: {
  row: NotePage;
  properties: DatabaseProperty[];
  exclude?: string | undefined;
  limit: number;
}) {
  const chips = properties
    .filter((property) => property.id !== exclude)
    .map((property) => ({
      property,
      value: valueText(row.properties?.[property.id], property.type),
    }))
    .filter((chip) =>
      chip.property.type === "image" ? rowImages(row, chip.property.id).length > 0 : chip.value,
    )
    .slice(0, limit);
  if (!chips.length) return null;
  return (
    <span className="db-chips">
      {chips.map(({ property, value }) => {
        if (property.type === "image")
          return <ImageStrip key={property.id} row={row} property={property} />;
        if (property.type === "status")
          return (
            <OptionTag key={property.id} property={property} value={propertyValue(row, property)} />
          );
        if (property.type === "select")
          return <OptionTag key={property.id} property={property} value={value} />;
        if (property.type === "multi_select") {
          return propertyValues(row, property).map((name) => (
            <OptionTag key={`${property.id}:${name}`} property={property} value={name} />
          ));
        }
        if (property.type === "person") {
          return (
            <span key={property.id} className="db-chip">
              <Avatar name={value} size={16} />
              {value}
            </span>
          );
        }
        return (
          <span key={property.id} className="db-chip">
            {property.type === "date" ? formatDay(value) : shownText(value)}
          </span>
        );
      })}
    </span>
  );
}

/** The first lines a page actually says, for cards that preview it. */

/* ── Layouts ───────────────────────────────────────────────────────────── */

/** A click that asks for the whole page rather than the side peek, as a
 *  link does everywhere in Notes. */
const fullPage = (event: { metaKey: boolean; ctrlKey: boolean }) => event.metaKey || event.ctrlKey;

/** Opens a link in a row's name to a page of this workspace (`#page`) the
 *  way the row itself opens: beside, in the side peek, or whole. */
const pageOpener =
  (onOpen: (pageId: string, full?: boolean) => void) => (href: string, full: boolean) => {
    const pageId = href.replace(/^#/, "").split(":")[0];
    if (pageId) onOpen(pageId, full);
  };

/** Where the caret lands when a name starts being typed: after it (a row
 *  just made), over all of it (the pencil, so a new name is simply typed
 *  over the old), or at an offset among its words (a press in its cell). */
type RenameCaret = "end" | "all" | number;

interface RowRenaming {
  /** The row whose name is being typed, if one is. */
  renamingId: string | null;
  renameCaret: RenameCaret;
  onStartRename(pageId: string, caret?: RenameCaret): void;
  onStopRename(): void;
  onRename(row: NotePage, name: InlineContent): void;
}

function RowName({
  row,
  mark,
  titleClass,
  label,
  readOnly,
  renaming,
  caret,
  onOpen,
  onStopRename,
  onRename,
}: {
  row: NotePage;
  /** The row's page mark as the layout draws it (`RowPageMark`) — for a row
   *  that is its values alone, the mark's empty room, so every name starts
   *  in one place — or nothing, in a minimal table. */
  mark: ReactNode;
  /** The name's own class: `db__row-title` in the table, `db-list__title` in
   *  the list — the text at rest and the field while typing. */
  titleClass: string;
  /** What the row-name column is called. */
  label: string;
  readOnly: boolean;
  renaming: boolean;
  caret: RenameCaret;
  onOpen(pageId: string, full?: boolean): void;
  onStopRename(): void;
  onRename(row: NotePage, name: InlineContent): void;
}) {
  if (renaming && !readOnly) {
    return (
      <>
        {mark}
        <TitleField
          className={titleClass}
          content={pageTitleContent(row)}
          placeholder="Untitled"
          label={label}
          historyField="title"
          focusOnMount={caret}
          onChange={(next) => onRename(row, next)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== "Escape") return;
            event.preventDefault();
            event.currentTarget.blur();
          }}
          onBlur={() => onStopRename()}
          onOpenPage={pageOpener(onOpen)}
        />
      </>
    );
  }
  return (
    <>
      {mark}
      {row.title ? (
        <span
          className={titleClass}
          onClick={(event) => {
            const href = linkedWordsAt(event.target);
            if (!href) return;
            // Its link, not the name to type: the cell is not told.
            event.stopPropagation();
            followHref(href, fullPage(event), pageOpener(onOpen));
          }}
        >
          <NameWords content={pageTitleContent(row)} />
        </span>
      ) : (
        <span className={titleClass} data-empty="" />
      )}
    </>
  );
}

/** The mark before the name of a row with anything in it: its icon, or a
 *  page's. Pressed, it opens the row as the row's Open does — beside, in
 *  the side peek; ⌘/Ctrl, whole. */
function RowPageMark({
  row,
  className,
  size,
  onOpen,
}: {
  row: NotePage;
  className: string;
  size: number;
  onOpen(pageId: string, full?: boolean): void;
}) {
  return (
    <button
      type="button"
      className={`${className} db__row-mark`}
      aria-label={`Open ${row.title || "Untitled"}`}
      onClick={(event) => {
        event.stopPropagation();
        onOpen(row.id, fullPage(event));
      }}
    >
      {row.icon || <FileText size={size} />}
    </button>
  );
}

const pressName = (
  event: ReactMouseEvent<HTMLElement>,
  row: NotePage,
  titleClass: string,
  readOnly: boolean,
  onStartRename: (pageId: string, caret?: RenameCaret) => void,
) => {
  if (
    readOnly ||
    event.button !== 0 ||
    (event.target as Element).closest("a, button, input, .name-link, [contenteditable='true']")
  )
    return;
  event.preventDefault();
  const cell = event.currentTarget;
  const field = () => cell.querySelector<HTMLElement>(`.${titleClass}[contenteditable='true']`);
  const words = field() ?? cell.querySelector<HTMLElement>(`.${titleClass}`);
  const anchor = words ? offsetNearPoint(words, event.clientX, event.clientY) : 0;
  const typing = field();
  if (typing) {
    typing.focus({ preventScroll: true });
    selectBetween(typing, anchor, anchor);
  } else {
    onStartRename(row.id, anchor);
  }
  const move = (moved: MouseEvent) => {
    const element = field();
    if (element)
      selectBetween(element, anchor, offsetNearPoint(element, moved.clientX, moved.clientY));
  };
  const up = (released: MouseEvent) => {
    window.removeEventListener("mousemove", move);
    window.removeEventListener("mouseup", up);
    // The field offers its format bar when a press lets go over it.
    const element = field();
    if (element && !element.contains(released.target as Node))
      element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  };
  window.addEventListener("mousemove", move);
  window.addEventListener("mouseup", up);
};

/** What a row offers when it is pointed at: Notion's Open — the row as the
 *  page it is, beside, in the side peek; ⌘/Ctrl, whole. */
function RowActions({
  row,
  onOpen,
}: {
  row: NotePage;
  onOpen(pageId: string, full?: boolean): void;
}) {
  return (
    <span className="db__row-actions">
      <Tooltip label="Open">
        <button
          type="button"
          className="db__open"
          aria-label={`Open ${row.title || "Untitled"}`}
          onClick={(event) => onOpen(row.id, fullPage(event))}
        >
          <Maximize2 size={13} />
        </button>
      </Tooltip>
    </span>
  );
}

/** Where a dragged row lands beside the row it is dropped on. */
type RowPlace = "before" | "after";

/** A row's box in the table's margin, and the head's, which picks every
 *  row — a dash while some are picked. */
function PickBox({
  label,
  checked,
  onPick,
}: {
  label: string;
  checked: boolean | "mixed";
  onPick(range: boolean): void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      className={`checkbox db__pick ${checked ? "is-checked" : ""}`}
      onClick={(event) => onPick(event.shiftKey)}
    >
      {checked === "mixed" ? <Minus /> : <Check />}
    </button>
  );
}

/** A row's handle and box, in the margin before its name. The handle
 *  drags the row to a new place, or — pressed — opens its menu. */
function RowGutter({
  name,
  picked,
  onPick,
  onDragStart,
  onDragEnd,
  onMenu,
}: {
  name: string;
  picked: boolean;
  onPick(range: boolean): void;
  onDragStart(event: DragEvent<HTMLElement>): void;
  onDragEnd(): void;
  onMenu(anchor: AnchorRect): void;
}) {
  return (
    <div className="db__gutter-tools">
      {/* A span, not a button: a button cannot be dragged everywhere. */}
      <span
        role="button"
        tabIndex={0}
        className="db__grip"
        aria-label={`Move ${name}`}
        aria-haspopup="menu"
        draggable
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onClick={(event) => onMenu(rectOf(event.currentTarget))}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          onMenu(rectOf(event.currentTarget));
        }}
      >
        <GripVertical size={14} />
      </span>
      <PickBox label={`Select ${name}`} checked={picked} onPick={onPick} />
    </div>
  );
}

interface LayoutProps {
  rows: NotePage[];
  properties: DatabaseProperty[];
  /** The rows that are their values alone (`isBareRow`): no page mark. */
  bare: ReadonlySet<string>;
  peekId: string | null;
  /** Opens a row: beside, in the side peek, or — `full` — as the page. */
  onOpen(pageId: string, full?: boolean): void;
  onAdd(values?: Record<string, string>): void;
  /** A viewer's copy: nothing in it adds, moves, renames or edits a cell. */
  readOnly: boolean;
}

/** A column's head: its mark and its name. Pressed, it opens the column's
 *  menu — its name, its type, a sort, a column beside it — as Notion's does;
 *  for a reader who may only look it is a label. */
function ColumnHead({
  icon,
  label,
  open,
  readOnly,
  onMenu,
  onPress,
}: {
  icon: ReactNode;
  label: string;
  open: boolean;
  readOnly: boolean;
  onMenu(anchor: AnchorRect): void;
  /** A press that may become a drag, moving the column. */
  onPress?: ((event: ReactPointerEvent<HTMLElement>) => void) | undefined;
}) {
  const content = (
    <>
      {icon}
      <span className="db__th-name">{label}</span>
    </>
  );
  if (readOnly) return <div className="db__th">{content}</div>;
  return (
    <button
      type="button"
      className={`db__th ${open ? "is-open" : ""}`}
      aria-haspopup="menu"
      aria-expanded={open}
      onPointerDown={onPress}
      onClick={(event) => onMenu(rectOf(event.currentTarget))}
    >
      {content}
    </button>
  );
}

/** The row-name column's width until someone drags it: nearly half the
 *  database, never under a name's worth nor over 440px — the properties
 *  scroll past it (see `.db__name`). */
const TITLE_DEFAULT_WIDTH = "max(168px, min(440px, 48cqi))";

/** The edge of a column's head, dragged to make the column wider or
 *  narrower — Notion's, a blue line where the pointer takes it. */
function ColumnResize({
  column,
  active,
  onStart,
}: {
  column: string;
  active: boolean;
  onStart(column: string, event: ReactPointerEvent<HTMLElement>): void;
}) {
  return (
    <span
      className={`db__resize ${active ? "is-active" : ""}`}
      aria-hidden="true"
      data-resize={column}
      onPointerDown={(event) => onStart(column, event)}
    />
  );
}

function TableLayout({
  rows,
  properties,
  bare,
  peekId,
  renamingId,
  renameCaret,
  onStartRename,
  onStopRename,
  onOpen,
  onAddInline,
  onRename,
  onSetProperty,
  onAddOption,
  onRecolorOption,
  onAddProperty,
  readOnly,
  minimal,
  view,
  titleLabel,
  titleIcon,
  menuColumn,
  onColumnMenu,
  onResize,
  onMoveColumn,
  onLoadLimit,
  onMoveRows,
  onDeleteRows,
  onRowMenu,
}: LayoutProps &
  RowRenaming & {
    onAddInline(): void;
    onSetProperty(row: NotePage, propertyId: string, value: PropertyValue): void;
    /** A new option of a Select or a Multi-select, typed into a cell's picker. */
    onAddOption(propertyId: string, name: string): void;
    onRecolorOption(propertyId: string, name: string, color: OptionColor): void;
    onAddProperty(anchor: AnchorRect): void;
    minimal: boolean;
    /** The view drawn — its widths are the columns'. */
    view: View;
    /** What the row-name column is called, and the mark it was given. */
    titleLabel: string;
    titleIcon: string | undefined;
    /** The column whose menu is open, if one is. */
    menuColumn: string | null;
    onColumnMenu(column: string, anchor: AnchorRect): void;
    /** A column dragged to a new width, when the drag ends. */
    onResize(column: string, width: number): void;
    /** A property's column dragged by its head and let go at `slot`, a place
     *  between the properties (0 before the first). */
    onMoveColumn(column: string, slot: number): void;
    /** The load limit's menu, asked for beside "Load more". */
    onLoadLimit(anchor: AnchorRect): void;
    /** Rows dragged by a handle and dropped beside another row, where the
     *  pointer let go. */
    onMoveRows(ids: string[], targetId: string, place: RowPlace, anchor: AnchorRect): void;
    /** The picked rows, to the trash. */
    onDeleteRows(ids: string[]): void;
    /** A row's menu, from its handle. */
    onRowMenu(rowId: string, anchor: AnchorRect): void;
  }) {
  const [count, loadMore] = useSteps(loadLimit(view));
  const shown = rows.length > count ? rows.slice(0, count) : rows;
  /* Notion's margin before the names: each row's handle, which drags it
     (and every row picked with it) to a new place or opens its menu, and its
     box, which picks it. A reader who may only look has neither. */
  const gutter = !readOnly;
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const lastPicked = useRef<string | null>(null);
  // The rows picked that are still here: one deleted or filtered out is not.
  const selected = useMemo(
    () => shown.filter((row) => picked.has(row.id)).map((row) => row.id),
    [picked, shown],
  );
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const [dragging, setDragging] = useState<readonly string[] | null>(null);
  const draggingRef = useRef<readonly string[] | null>(null);
  const [drop, setDrop] = useState<{ id: string; place: RowPlace } | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const cellKeys = useTableKeys({
    wrapRef,
    rows: shown,
    properties,
    readOnly,
    onStartRename,
    onSetProperty,
  });

  // A shift-click picks every row from the last one picked to this one.
  const pick = useCallback(
    (rowId: string, range: boolean) => {
      const from =
        range && lastPicked.current ? shown.findIndex((row) => row.id === lastPicked.current) : -1;
      const to = shown.findIndex((row) => row.id === rowId);
      setPicked((current) => {
        const next = new Set(current);
        if (from >= 0 && to >= 0) {
          for (const row of shown.slice(Math.min(from, to), Math.max(from, to) + 1))
            next.add(row.id);
        } else if (next.has(rowId)) {
          next.delete(rowId);
        } else {
          next.add(rowId);
        }
        return next;
      });
      lastPicked.current = rowId;
    },
    [shown],
  );

  /* Picked rows stay picked until Escape or a click anywhere else; Delete
     sends them to the trash, as Notion's do. */
  const anyPicked = selected.length > 0;
  const deleteRef = useRef<() => void>(() => {});
  deleteRef.current = () => {
    onDeleteRows(selected);
    setPicked(new Set());
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useEffect(() => {
    if (!anyPicked) return;
    const key = (event: KeyboardEvent) => {
      const target = event.target as Element | null;
      if (target?.closest("input, textarea, [contenteditable='true']")) return;
      if (event.key === "Escape") {
        event.preventDefault();
        setPicked(new Set());
      } else if (event.key === "Backspace" || event.key === "Delete") {
        event.preventDefault();
        deleteRef.current();
      }
    };
    const away = (event: PointerEvent) => {
      const target = event.target as Node;
      if (wrapRef.current?.contains(target) || barRef.current?.contains(target)) return;
      setPicked(new Set());
    };
    window.addEventListener("keydown", key);
    window.addEventListener("pointerdown", away, true);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("pointerdown", away, true);
    };
  }, [anyPicked]);

  /* A handle picks its row up — every picked row, when it is one of them —
     the whole row drawn under the pointer; the rows it passes say where it
     would land, Notion's blue line above or below. */
  const startDrag = useCallback(
    (event: DragEvent<HTMLElement>, rowId: string) => {
      const ids = selectedSet.has(rowId) ? selected : [rowId];
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/x-notes-row", rowId);
      const line = event.currentTarget.closest("tr");
      if (line) {
        const box = line.getBoundingClientRect();
        event.dataTransfer.setDragImage(line, event.clientX - box.left, event.clientY - box.top);
      }
      draggingRef.current = ids;
      setDragging(ids);
    },
    [selected, selectedSet],
  );
  const endDrag = useCallback(() => {
    draggingRef.current = null;
    setDragging(null);
    setDrop(null);
  }, []);
  const placeOver = (event: DragEvent<HTMLElement>): RowPlace => {
    const box = event.currentTarget.getBoundingClientRect();
    return event.clientY < box.top + box.height / 2 ? "before" : "after";
  };
  const overRow = useCallback((event: DragEvent<HTMLTableRowElement>, rowId: string) => {
    const ids = draggingRef.current;
    if (!ids) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const place = placeOver(event);
    setDrop((current) => {
      if (ids.includes(rowId)) return null;
      return current?.id === rowId && current.place === place ? current : { id: rowId, place };
    });
  }, []);
  const dropOnRow = useCallback(
    (event: DragEvent<HTMLTableRowElement>, rowId: string) => {
      const ids = draggingRef.current;
      if (!ids) return;
      event.preventDefault();
      const place = placeOver(event);
      endDrag();
      if (!ids.includes(rowId))
        onMoveRows([...ids], rowId, place, pointRect(event.clientX, event.clientY));
    },
    [endDrag, onMoveRows],
  );
  /* A column being dragged is drawn at its new width at once and written to
     the view when the drag ends: one step of undo, and nothing sent to
     anyone while the pointer is still moving. */
  const [resizing, setResizing] = useState<{ column: string; width: number } | null>(null);
  const endResize = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useEffect(() => () => endResize.current?.(), []);
  const widthOf = (column: string) =>
    resizing?.column === column ? resizing.width : columnWidth(view, column);
  const titleWidth = widthOf(TITLE_COLUMN);
  const title = titleWidth === undefined ? TITLE_DEFAULT_WIDTH : `${titleWidth}px`;
  const widths = properties.map((property) => widthOf(property.id) ?? COLUMN_WIDTH.property);
  const fixed = widths.reduce((sum, width) => sum + width, minimal ? 0 : COLUMN_WIDTH.addProperty);
  const tableWidth = `calc(${title} + ${fixed}px)`;
  // The handles' margin is the table's too, before its names.
  const gutterWidth = gutter ? `calc(${tableWidth} + var(--db-gutter))` : tableWidth;
  /* Names and Text values wrap onto the lines below, the row growing to
     hold them, as Notion's do — each column unless its "Wrap text" is off.
     Read as plain values, so the rows below redraw only when one changes. */
  const namesWrap = columnWraps(view, TITLE_COLUMN);
  const oneLine = properties
    .filter((property) => !columnWraps(view, property.id))
    .map((property) => property.id)
    .join("\n");

  const startResize = (column: string, event: ReactPointerEvent<HTMLElement>) => {
    const handle = event.currentTarget;
    const head = handle.closest("th");
    if (event.button !== 0 || !head || readOnly) return;
    event.preventDefault();
    const pointer = event.pointerId;
    const startX = event.clientX;
    const from = columnWidth(view, column) ?? head.getBoundingClientRect().width;
    let width = clampColumnWidth(from);
    const move = (moved: PointerEvent) => {
      width = clampColumnWidth(from + moved.clientX - startX);
      setResizing({ column, width });
    };
    const finish = (keep: boolean) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", escape, true);
      if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
      document.documentElement.classList.remove("is-resizing-column");
      endResize.current = null;
      setResizing(null);
      if (keep && width !== Math.round(from)) onResize(column, width);
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    // Escape puts the column back where the drag found it.
    const escape = (key: KeyboardEvent) => {
      if (key.key !== "Escape") return;
      key.preventDefault();
      key.stopPropagation();
      finish(false);
    };
    handle.setPointerCapture(pointer);
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape, true);
    document.documentElement.classList.add("is-resizing-column");
    endResize.current = cancel;
    setResizing({ column, width });
  };

  const [moving, setMoving] = useState<{
    column: string;
    dx: number;
    slot: number;
    line: { left: number; height: number } | null;
  } | null>(null);
  const endMove = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useEffect(() => () => endMove.current?.(), []);
  const startMove = (column: string, event: ReactPointerEvent<HTMLElement>) => {
    const wrap = wrapRef.current;
    if (event.button !== 0 || readOnly || !wrap) return;
    const startX = event.clientX;
    const from = properties.findIndex((property) => property.id === column);
    let slot = from;
    let dragged = false;
    const heads = () =>
      [...wrap.querySelectorAll<HTMLElement>("thead th[data-column]")].filter(
        (head) => head.dataset.column !== TITLE_COLUMN,
      );
    const move = (moved: PointerEvent) => {
      const dx = moved.clientX - startX;
      if (!dragged && Math.abs(dx) < 4) return;
      if (!dragged) document.documentElement.classList.add("is-moving-column");
      dragged = true;
      const boxes = heads().map((head) => head.getBoundingClientRect());
      slot = boxes.filter((box) => box.left + box.width / 2 < moved.clientX).length;
      // Let go beside itself, the column stays where it is: no line.
      const still = slot === from || slot === from + 1;
      const edge = slot < boxes.length ? boxes[slot]!.left : boxes[boxes.length - 1]!.right;
      const table = wrap.querySelector("table");
      const line =
        still || !table
          ? null
          : {
              left: edge - wrap.getBoundingClientRect().left + wrap.scrollLeft,
              height: table.offsetHeight,
            };
      setMoving({ column, dx, slot, line });
    };
    const finish = (keep: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", escape, true);
      document.documentElement.classList.remove("is-moving-column");
      endMove.current = null;
      setMoving(null);
      if (!dragged) return;
      // The click that ends a drag opens no menu.
      const swallow = (click: MouseEvent) => click.stopPropagation();
      window.addEventListener("click", swallow, true);
      setTimeout(() => window.removeEventListener("click", swallow, true));
      if (keep && slot !== from && slot !== from + 1) onMoveColumn(column, slot);
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    // Escape puts the column back where the drag found it.
    const escape = (key: KeyboardEvent) => {
      if (key.key !== "Escape") return;
      key.preventDefault();
      key.stopPropagation();
      finish(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape, true);
    endMove.current = cancel;
  };

  /* The rows, kept while only a width changes: a drag redraws the columns,
     never every cell. */
  const body = useMemo(() => {
    const keptToOneLine = new Set(oneLine.split("\n"));
    return (
      <tbody>
        {shown.map((row) => (
          <tr
            key={row.id}
            className={
              [
                peekId === row.id ? "is-peeked" : "",
                selectedSet.has(row.id) ? "is-selected" : "",
                dragging?.includes(row.id) ? "is-dragging" : "",
                drop?.id === row.id ? `is-drop-${drop.place}` : "",
              ]
                .join(" ")
                .trim() || undefined
            }
            data-page-id={row.id}
            onDragOver={gutter ? (event) => overRow(event, row.id) : undefined}
            onDrop={gutter ? (event) => dropOnRow(event, row.id) : undefined}
          >
            {gutter ? (
              <td className="db__gutter">
                <RowGutter
                  name={row.title || "Untitled"}
                  picked={selectedSet.has(row.id)}
                  onPick={(range) => pick(row.id, range)}
                  onDragStart={(event) => startDrag(event, row.id)}
                  onDragEnd={endDrag}
                  onMenu={(anchor) => onRowMenu(row.id, anchor)}
                />
              </td>
            ) : null}
            {/* The name is a link to the page, as Notion's is; the cell
                around it is where the name is typed — all of it, below a
                short name in a row that another cell's words make tall too. */}
            <td
              data-cell={TITLE_COLUMN}
              className={`db__name ${readOnly ? "" : "is-renamable"}`}
              onMouseDown={(event) =>
                pressName(event, row, "db__row-title", readOnly, onStartRename)
              }
            >
              <div className={`db__row-name ${namesWrap ? "is-wrapped" : ""}`}>
                <RowName
                  row={row}
                  mark={
                    minimal ? null : bare.has(row.id) ? (
                      <span className="db__row-icon" aria-hidden="true" />
                    ) : (
                      <RowPageMark row={row} className="db__row-icon" size={14} onOpen={onOpen} />
                    )
                  }
                  titleClass="db__row-title"
                  label={titleLabel}
                  readOnly={readOnly}
                  renaming={row.id === renamingId}
                  caret={renameCaret}
                  onOpen={onOpen}
                  onStopRename={onStopRename}
                  onRename={onRename}
                />
                {row.id === renamingId ? null : <RowActions row={row} onOpen={onOpen} />}
              </div>
            </td>
            {properties.map((property) => (
              <td key={property.id} data-cell={property.id}>
                <PropertyEditor
                  property={property}
                  value={row.properties?.[property.id]}
                  row={row}
                  readOnly={readOnly}
                  wrap={!keptToOneLine.has(property.id)}
                  cell
                  onChange={(next) => onSetProperty(row, property.id, next)}
                  onCreateOption={(name) => onAddOption(property.id, name)}
                  onRecolorOption={(name, color) => onRecolorOption(property.id, name, color)}
                />
              </td>
            ))}
            {minimal ? null : <td />}
          </tr>
        ))}
      </tbody>
    );
  }, [
    bare,
    dragging,
    drop,
    dropOnRow,
    endDrag,
    gutter,
    minimal,
    namesWrap,
    onAddOption,
    onOpen,
    onRecolorOption,
    oneLine,
    onRename,
    onRowMenu,
    onSetProperty,
    onStartRename,
    onStopRename,
    overRow,
    peekId,
    pick,
    properties,
    readOnly,
    renameCaret,
    renamingId,
    selectedSet,
    shown,
    startDrag,
    titleLabel,
  ]);

  const allPicked = anyPicked && selected.length === shown.length;

  return (
    <>
      {anyPicked ? (
        <div className="db__selection-anchor">
          <div ref={barRef} className="db__selection" role="toolbar" aria-label="Picked rows">
            <span className="db__selection-count">{selected.length} selected</span>
            <Tooltip label="Delete">
              <button
                type="button"
                className="db__tool"
                aria-label="Delete"
                onClick={() => deleteRef.current()}
              >
                <Trash2 size={15} />
              </button>
            </Tooltip>
          </div>
        </div>
      ) : null}
      <div
        ref={wrapRef}
        className={`db__table-wrap scroller ${gutter ? "has-gutter" : ""} ${anyPicked ? "has-picked" : ""}`}
        tabIndex={-1}
        onKeyDown={cellKeys.onKeyDown}
        onKeyDownCapture={cellKeys.onKeyDownCapture}
        onBlur={cellKeys.onBlur}
      >
        <table className="db__table" style={{ width: gutterWidth }}>
          <colgroup>
            {gutter ? <col className="db__gutter-col" /> : null}
            <col style={{ width: title }} />
            {properties.map((property, index) => (
              <col key={property.id} style={{ width: widths[index] }} />
            ))}
            {minimal ? null : <col />}
          </colgroup>
          <thead>
            <tr>
              {gutter ? (
                <th className="db__gutter">
                  <div className="db__gutter-tools">
                    <PickBox
                      label="Select all"
                      checked={allPicked ? true : anyPicked ? "mixed" : false}
                      onPick={() =>
                        setPicked(allPicked ? new Set() : new Set(shown.map((row) => row.id)))
                      }
                    />
                  </div>
                </th>
              ) : null}
              <th className="db__name" data-column={TITLE_COLUMN}>
                <ColumnHead
                  icon={minimal ? null : <TitleIcon icon={titleIcon} />}
                  label={titleLabel}
                  open={menuColumn === TITLE_COLUMN}
                  readOnly={readOnly}
                  onMenu={(anchor) => onColumnMenu(TITLE_COLUMN, anchor)}
                />
                {readOnly ? null : (
                  <ColumnResize
                    column={TITLE_COLUMN}
                    active={resizing?.column === TITLE_COLUMN}
                    onStart={startResize}
                  />
                )}
              </th>
              {properties.map((property) => (
                <th
                  key={property.id}
                  data-column={property.id}
                  className={moving?.column === property.id ? "is-moving" : undefined}
                  style={
                    moving?.column === property.id
                      ? { transform: `translateX(${moving.dx}px)` }
                      : undefined
                  }
                >
                  <ColumnHead
                    icon={minimal ? null : <PropertyIcon property={property} />}
                    label={propertyName(property)}
                    open={menuColumn === property.id}
                    readOnly={readOnly}
                    onMenu={(anchor) => onColumnMenu(property.id, anchor)}
                    onPress={(event) => startMove(property.id, event)}
                  />
                  {readOnly ? null : (
                    <ColumnResize
                      column={property.id}
                      active={resizing?.column === property.id}
                      onStart={startResize}
                    />
                  )}
                </th>
              ))}
              {minimal ? null : (
                <th className="db__add-property">
                  <Tooltip label="Add property">
                    <button
                      type="button"
                      aria-label="Add property"
                      onClick={(event) => onAddProperty(rectOf(event.currentTarget))}
                    >
                      <Plus size={15} />
                    </button>
                  </Tooltip>
                </th>
              )}
            </tr>
          </thead>
          {body}
        </table>
        {moving?.line != null ? (
          <div className="db__column-drop" style={moving.line} aria-hidden="true" />
        ) : null}
        {shown.length < rows.length ? (
          <LoadMore
            style={{ width: tableWidth }}
            onMore={loadMore}
            onLimit={readOnly ? undefined : onLoadLimit}
          />
        ) : null}
        {readOnly ? null : (
          <button
            type="button"
            className="db__add-row"
            style={{ width: tableWidth }}
            onClick={onAddInline}
          >
            <Plus size={15} />
            New page
          </button>
        )}
      </div>
    </>
  );
}

/** How many rows a view draws: its load limit at first, and that many more
 *  at each "Load more" — as Notion's views draw a large database. */
function useSteps(limit: number): [number, () => void] {
  const [loads, setLoads] = useState(1);
  return [limit * loads, () => setLoads((count) => count + 1)];
}

/** A view's "Load more", and beside it the menu of its load limit. */
function LoadMore({
  onMore,
  onLimit,
  style,
}: {
  onMore(): void;
  onLimit?: ((anchor: AnchorRect) => void) | undefined;
  style?: CSSProperties | undefined;
}) {
  return (
    <div className="db__load-more" style={style}>
      <button type="button" className="db__load-more-button" onClick={onMore}>
        <ArrowDown size={15} />
        Load more
      </button>
      {onLimit ? (
        <Tooltip label="Load limit">
          <button
            type="button"
            className="db__tool"
            aria-label="Load limit"
            onClick={(event) => onLimit(rectOf(event.currentTarget))}
          >
            <MoreHorizontal size={16} />
          </button>
        </Tooltip>
      ) : null}
    </div>
  );
}

function BoardLayout({
  rows,
  properties,
  property,
  onOpen,
  onMove,
  renamingId,
  onStartRename,
  onStopRename,
  onRename,
  onAddInline,
  readOnly,
  limit,
}: LayoutProps &
  CardEditing & {
    property: DatabaseProperty;
    onMove(row: NotePage, value: string): void;
    limit: number;
  }) {
  const [dragRowId, setDragRowId] = useState<string | null>(null);
  const [dropColumn, setDropColumn] = useState<string | null>(null);
  // Each column draws its cards a step at a time, its own "Load more" below.
  const [loads, setLoads] = useState<Readonly<Record<string, number>>>({});
  const options = propertyOptions(property);
  // Every row in its column, from one pass over them.
  const byColumn = useMemo(() => {
    const groups = new Map<string, NotePage[]>();
    for (const row of rows) {
      const value = propertyValue(row, property);
      const group = groups.get(value);
      if (group) group.push(row);
      else groups.set(value, [row]);
    }
    return groups;
  }, [property, rows]);
  // A select can be unset; a status cannot (it reads as its first option). The
  // "No value" column is drawn only while something is in it — an empty extra
  // column is 260px a small window cannot spare.
  const unset = property.type === "select" ? (byColumn.get("") ?? []) : [];
  const columns = unset.length ? ["", ...options] : options;

  const onDrop = (value: string) => (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDropColumn(null);
    const row = rows.find((item) => item.id === dragRowId);
    setDragRowId(null);
    if (row) onMove(row, value);
  };

  return (
    <div className="board scroller">
      {columns.map((value) => {
        const items = byColumn.get(value) ?? [];
        const count = limit * (loads[value] ?? 1);
        const label = value || `No ${propertyName(property)}`;
        return (
          <section
            key={value || "none"}
            className={`board__column ${dropColumn === value ? "is-drop-target" : ""}`}
            aria-label={label}
            onDragOver={(event) => {
              if (!dragRowId) return;
              event.preventDefault();
              setDropColumn(value);
            }}
            onDragLeave={() => setDropColumn((current) => (current === value ? null : current))}
            onDrop={onDrop(value)}
          >
            <header className="board__column-head">
              {value ? (
                <OptionTag property={property} value={value} />
              ) : (
                <span className="tag">{label}</span>
              )}
              <span className="board__count">{items.length}</span>
              {readOnly ? null : (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`New row in ${label}`}
                  onClick={() => onAddInline(value ? { [property.id]: value } : undefined)}
                >
                  <Plus size={15} />
                </button>
              )}
            </header>
            {(items.length > count ? items.slice(0, count) : items).map((row) => {
              const preview = pagePreview(row, 1)[0];
              const renaming = row.id === renamingId;
              return (
                <div
                  key={row.id}
                  className={`board__card ${dragRowId === row.id ? "is-dragging" : ""} ${renaming ? "is-renaming" : ""}`}
                  data-page-id={row.id}
                  // A card being renamed holds still: dragging to select its
                  // text must not pick the whole card up.
                  draggable={!renaming && !readOnly}
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/x-notes-row", row.id);
                    setDragRowId(row.id);
                  }}
                  onDragEnd={() => {
                    setDragRowId(null);
                    setDropColumn(null);
                  }}
                >
                  <CardTitle
                    row={row}
                    renaming={renaming}
                    className="board__card-title"
                    onOpen={onOpen}
                    onRename={onRename}
                    onStopRename={onStopRename}
                  />
                  <RowChips row={row} properties={properties} exclude={property.id} limit={3} />
                  {preview ? <p>{preview}</p> : null}
                  {renaming || readOnly ? null : (
                    <CardRename row={row} onStartRename={onStartRename} />
                  )}
                </div>
              );
            })}
            {items.length > count ? (
              <LoadMore
                onMore={() =>
                  setLoads((current) => ({ ...current, [value]: (current[value] ?? 1) + 1 }))
                }
              />
            ) : null}
            {/* A new card is made in its column with its name ready to type,
                as Notion's is — the blue New above opens a page instead. */}
            {readOnly ? null : (
              <button
                type="button"
                className="board__add"
                onClick={() => onAddInline(value ? { [property.id]: value } : undefined)}
              >
                <Plus size={14} />
                New
              </button>
            )}
          </section>
        );
      })}
    </div>
  );
}

function CardTitle({
  row,
  renaming,
  className,
  onOpen,
  onRename,
  onStopRename,
}: {
  row: NotePage;
  renaming: boolean;
  className: string;
  onOpen(pageId: string, full?: boolean): void;
  onRename(row: NotePage, name: InlineContent): void;
  onStopRename(): void;
}) {
  if (renaming) {
    return (
      <TitleField
        className={`${className} card-title-input`}
        content={pageTitleContent(row)}
        placeholder="Untitled"
        label="Name"
        historyField="title"
        focusOnMount="all"
        onChange={(next) => onRename(row, next)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== "Escape") return;
          event.preventDefault();
          event.currentTarget.blur();
        }}
        onBlur={onStopRename}
        onOpenPage={pageOpener(onOpen)}
      />
    );
  }
  return (
    <button
      type="button"
      className={`${className} card-open`}
      onClick={(event) => {
        // Linked words in the name open their link; anywhere else, the page.
        const href = linkedWordsAt(event.target);
        if (href) followHref(href, fullPage(event), pageOpener(onOpen));
        else onOpen(row.id, fullPage(event));
      }}
    >
      {row.icon ? <span aria-hidden="true">{row.icon}</span> : null}
      <span className="card-open__name">
        {row.title ? <NameWords content={pageTitleContent(row)} /> : "Untitled"}
      </span>
    </button>
  );
}

/** The pencil that appears on a card you point at, as on Notion's. */
function CardRename({
  row,
  onStartRename,
}: {
  row: NotePage;
  onStartRename(pageId: string): void;
}) {
  return (
    <Tooltip label="Rename">
      <button
        type="button"
        className="card-rename"
        aria-label={`Rename ${row.title || "Untitled"}`}
        onClick={() => onStartRename(row.id)}
      >
        <Pencil size={13} />
      </button>
    </Tooltip>
  );
}

interface CardEditing {
  renamingId: string | null;
  onStartRename(pageId: string): void;
  onStopRename(): void;
  onRename(row: NotePage, name: InlineContent): void;
  onAddInline(values?: Record<string, string>): void;
}

function ListLayout({
  rows,
  properties,
  bare,
  peekId,
  renamingId,
  renameCaret,
  onStartRename,
  onStopRename,
  onOpen,
  onAddInline,
  onRename,
  readOnly,
  titleLabel,
  limit,
  onLoadLimit,
}: LayoutProps &
  RowRenaming & {
    onAddInline(): void;
    titleLabel: string;
    limit: number;
    onLoadLimit(anchor: AnchorRect): void;
  }) {
  const [count, loadMore] = useSteps(limit);
  return (
    <div className="db-list">
      {(rows.length > count ? rows.slice(0, count) : rows).map((row) => (
        <div
          key={row.id}
          className={`db-list__row ${peekId === row.id ? "is-peeked" : ""}`}
          data-page-id={row.id}
        >
          <span
            className={`db-list__name ${readOnly ? "" : "is-renamable"}`}
            onMouseDown={(event) =>
              pressName(event, row, "db-list__title", readOnly, onStartRename)
            }
          >
            <RowName
              row={row}
              mark={
                bare.has(row.id) ? (
                  <span className="db-list__icon" aria-hidden="true" />
                ) : (
                  <RowPageMark row={row} className="db-list__icon" size={15} onOpen={onOpen} />
                )
              }
              titleClass="db-list__title"
              label={titleLabel}
              readOnly={readOnly}
              renaming={row.id === renamingId}
              caret={renameCaret}
              onOpen={onOpen}
              onStopRename={onStopRename}
              onRename={onRename}
            />
          </span>
          <RowChips row={row} properties={properties} limit={2} />
          {row.id === renamingId ? null : <RowActions row={row} onOpen={onOpen} />}
        </div>
      ))}
      {rows.length > count ? (
        <LoadMore onMore={loadMore} onLimit={readOnly ? undefined : onLoadLimit} />
      ) : null}
      <button type="button" className="db__add-row" onClick={onAddInline}>
        <Plus size={15} />
        New page
      </button>
    </div>
  );
}

/** What a gallery card shows above its name, as its view says (Notion's
 *  "Card preview"): a picture from an Image property, the page's cover, the
 *  page itself — its first lines, set small — or nothing at all. */
function CardTop({ row, preview }: { row: NotePage; preview: CardPreview }) {
  if (preview.kind === "none") return null;
  if (preview.kind === "image") return <CardImage row={row} property={preview.property} />;
  const blank = (
    <span className="db-card__glyph">{row.icon || <FileText size={22} strokeWidth={1.5} />}</span>
  );
  if (preview.kind === "cover") {
    const cover = pageCover(row);
    if (cover?.kind === "image") {
      return (
        <span className="db-card__preview db-card__preview--cover" aria-hidden="true">
          <CoverImage file={cover.file} className="db-card__cover-image" />
        </span>
      );
    }
    const background = cover?.background;
    return (
      <span
        className={`db-card__preview ${background ? "db-card__preview--cover" : "is-blank"}`}
        style={background ? { background } : undefined}
        aria-hidden="true"
      >
        {background ? null : blank}
      </span>
    );
  }
  const lines = pagePreview(row, 4);
  return (
    <span className={`db-card__preview ${lines.length ? "" : "is-blank"}`} aria-hidden="true">
      {lines.length ? lines.map((line, index) => <span key={index}>{line}</span>) : blank}
    </span>
  );
}

function GalleryLayout({
  rows,
  properties,
  preview,
  peekId,
  onOpen,
  renamingId,
  onStartRename,
  onStopRename,
  onRename,
  onAddInline,
  readOnly,
  limit,
  onLoadLimit,
}: LayoutProps &
  CardEditing & { preview: CardPreview; limit: number; onLoadLimit(anchor: AnchorRect): void }) {
  const [count, loadMore] = useSteps(limit);
  return (
    <>
      <div className={`db-gallery ${preview.kind === "none" ? "db-gallery--bare" : ""}`}>
        {(rows.length > count ? rows.slice(0, count) : rows).map((row) => {
          const renaming = row.id === renamingId;
          return (
            <div
              key={row.id}
              className={`db-card ${peekId === row.id ? "is-peeked" : ""} ${renaming ? "is-renaming" : ""}`}
              data-page-id={row.id}
            >
              <CardTop row={row} preview={preview} />
              <span className="db-card__body">
                <CardTitle
                  row={row}
                  renaming={renaming}
                  className="db-card__title"
                  onOpen={onOpen}
                  onRename={onRename}
                  onStopRename={onStopRename}
                />
                {/* The properties the view shows on its cards; the picture
                  already on top is not shown again. */}
                <RowChips
                  row={row}
                  properties={properties}
                  exclude={preview.kind === "image" ? preview.property.id : undefined}
                  limit={properties.length}
                />
              </span>
              {renaming || readOnly ? null : <CardRename row={row} onStartRename={onStartRename} />}
            </div>
          );
        })}
        {readOnly ? null : (
          <button type="button" className="db-card db-card--new" onClick={() => onAddInline()}>
            <Plus size={16} />
            New
          </button>
        )}
      </div>
      {rows.length > count ? (
        <LoadMore onMore={loadMore} onLimit={readOnly ? undefined : onLoadLimit} />
      ) : null}
    </>
  );
}

function CalendarLayout({
  rows,
  property,
  onOpen,
  onAdd,
  readOnly,
}: LayoutProps & { property: DatabaseProperty }) {
  const [cursor, setCursor] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const weekStart = useMemo(() => localeWeekStart(navigator.language), []);
  const days = monthGrid(cursor.year, cursor.month, weekStart);
  const today = isoDate(new Date());

  const byDay = useMemo(() => {
    const map = new Map<string, NotePage[]>();
    for (const row of rows) {
      const value = propertyValue(row, property);
      if (!ISO_DAY.test(value)) continue;
      const key = value.slice(0, 10);
      const day = map.get(key);
      if (day) day.push(row);
      else map.set(key, [row]);
    }
    return map;
  }, [property, rows]);

  const month = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(
    new Date(cursor.year, cursor.month, 1),
  );
  const weekdays = days
    .slice(0, 7)
    .map((day) => new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(day));
  const step = (delta: number) =>
    setCursor(({ year, month: current }) => {
      const next = new Date(year, current + delta, 1);
      return { year: next.getFullYear(), month: next.getMonth() };
    });

  return (
    <div className="db-cal">
      <div className="db-cal__bar">
        <strong className="db-cal__month">{month}</strong>
        <span className="db-cal__nav">
          <button
            type="button"
            className="icon-btn icon-btn--sm"
            aria-label="Previous month"
            onClick={() => step(-1)}
          >
            <ChevronLeft size={15} />
          </button>
          <button
            type="button"
            className="btn db-cal__today"
            onClick={() => {
              const now = new Date();
              setCursor({ year: now.getFullYear(), month: now.getMonth() });
            }}
          >
            Today
          </button>
          <button
            type="button"
            className="icon-btn icon-btn--sm"
            aria-label="Next month"
            onClick={() => step(1)}
          >
            <ChevronRight size={15} />
          </button>
        </span>
      </div>
      <div className="db-cal__grid" role="grid" aria-label={month}>
        {weekdays.map((weekday) => (
          <span key={weekday} className="db-cal__weekday" role="columnheader">
            {weekday}
          </span>
        ))}
        {days.map((day) => {
          const key = isoDate(day);
          const items = byDay.get(key) ?? [];
          const outside = day.getMonth() !== cursor.month;
          const label = new Intl.DateTimeFormat(undefined, {
            month: "long",
            day: "numeric",
          }).format(day);
          return (
            <div
              key={key}
              role="gridcell"
              aria-label={label}
              className={`db-cal__day ${outside ? "is-outside" : ""} ${key === today ? "is-today" : ""}`}
            >
              <span className="db-cal__date">{day.getDate()}</span>
              {readOnly ? null : (
                <button
                  type="button"
                  className="db-cal__add"
                  aria-label={`New row on ${label}`}
                  onClick={() => onAdd({ [property.id]: key })}
                >
                  <Plus size={12} />
                </button>
              )}
              {items.slice(0, 3).map((row) => (
                <button
                  type="button"
                  key={row.id}
                  className="db-cal__item"
                  data-page-id={row.id}
                  onClick={(event) => onOpen(row.id, fullPage(event))}
                >
                  {row.title || "Untitled"}
                </button>
              ))}
              {items.length > 3 ? (
                <span className="db-cal__more">+{items.length - 3} more</span>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** A gallery view's own settings, in its view menu (Notion's "Card preview"
 *  and "Properties"): what each card shows on top, and which properties it
 *  lists. Choosing leaves the menu open, so the cards can be seen change. */
function GallerySettings({
  view,
  properties,
  onChange,
}: {
  view: View;
  properties: DatabaseProperty[];
  onChange(next: View): void;
}) {
  const preview = cardPreview(view, properties);
  const shown = new Set(cardProperties(view, properties).map((property) => property.id));
  const choices: Array<{ value: string; label: string; icon: ReactNode; on: boolean }> = [
    { value: "none", label: "None", icon: <EyeOff size={16} />, on: preview.kind === "none" },
    {
      value: "cover",
      label: "Page cover",
      icon: <PanelTop size={16} />,
      on: preview.kind === "cover",
    },
    {
      value: "content",
      label: "Page content",
      icon: <FileText size={16} />,
      on: preview.kind === "content",
    },
    ...properties
      .filter((property) => property.type === "image")
      .map((property) => ({
        value: property.id,
        label: propertyName(property),
        icon: <PropertyIcon property={property} />,
        on: preview.kind === "image" && preview.property.id === property.id,
      })),
  ];
  return (
    <>
      <div className="menu__section-title">Card preview</div>
      {choices.map((choice) => (
        <MenuItem
          key={choice.value}
          icon={choice.icon}
          label={choice.label}
          selected={choice.on}
          onSelect={() => onChange({ ...view, card_preview: choice.value })}
        />
      ))}
      {properties.length ? (
        <>
          <div className="menu__section-title">Properties</div>
          {properties.map((property) => (
            <MenuItem
              key={property.id}
              icon={<PropertyIcon property={property} />}
              label={propertyName(property)}
              selected={shown.has(property.id)}
              onSelect={() => onChange(toggleCardProperty(view, properties, property.id))}
            />
          ))}
        </>
      ) : null}
    </>
  );
}

/* ── The database ──────────────────────────────────────────────────────── */

type MenuState =
  | {
      kind: "filter" | "sort" | "property" | "add-view" | "views" | "load-limit";
      anchor: AnchorRect;
    }
  | { kind: "view"; anchor: AnchorRect; viewId: string }
  /* A row's menu, opened where it was right-clicked in any view. */
  | { kind: "row"; anchor: AnchorRect; rowId: string }
  /* Rows dropped in a sorted table: the sort goes first, or they stay. */
  | { kind: "reorder"; anchor: AnchorRect; ids: string[]; targetId: string; place: RowPlace }
  /* A column's menu: a property's id, or TITLE_COLUMN. With no anchor yet it
     is for a column just made, opened under its head once the head is drawn. */
  | { kind: "column"; column: string; anchor: AnchorRect | null };

function revealColumn(head: HTMLElement): void {
  const wrap = head.closest<HTMLElement>(".db__table-wrap");
  if (!wrap) return;
  const pinned = wrap.querySelector<HTMLElement>("th.db__name")?.offsetWidth ?? 0;
  const left = head.offsetLeft;
  const right = left + head.offsetWidth;
  if (left < wrap.scrollLeft + pinned) wrap.scrollLeft = Math.max(0, left - pinned);
  else if (right > wrap.scrollLeft + wrap.clientWidth) wrap.scrollLeft = right - wrap.clientWidth;
}

export function DatabaseView({
  databaseId,
  variant,
  readOnly: heldReadOnly = false,
  title,
}: {
  databaseId: string;
  variant: "page" | "inline";
  /** Nothing changed from here, even for someone who may change it: shown
   *  "Read only here", or in an old version of the page. */
  readOnly?: boolean | undefined;
  /** An inline database's name, drawn at the start of its toolbar's row; on
   *  its own page the name is the page's. */
  title?: ReactNode;
}) {
  const {
    document,
    preferences,
    setPreference,
    updatePage: writePage,
    createPage,
    selectPage,
    archivePage,
    canEdit,
    commitWrites,
    platform,
  } = useWorkspace();
  // Its rows are read while it is drawn: the workspace holds none of its own.
  useReading(`rows:${databaseId}`, (opened) => opened.openRows(databaseId));
  const { peekPageId, openPeek, closePeek, toast } = useUi();
  const readOnly = heldReadOnly || !canEdit(databaseId);
  const updatePage = (pageId: string, patch: PagePatch) => {
    if (!readOnly) writePage(pageId, patch);
  };
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  // The row whose name is being typed — a table's or a list's row, or a card.
  const [renaming, setRenaming] = useState<{ id: string; caret: RenameCaret } | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const viewTabs = useRovingFocus<HTMLDivElement>({ items: "[role=tab]", activate: true });
  const panelId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);

  /* The database and its rows, each redrawn only when it changes: typing in
     a page elsewhere leaves every database as it is. */
  const database = usePage(databaseId);
  const allRows = useWorkspaceState((state) => databaseRows(state.pages, databaseId), sameItems);
  // The rows that are their values alone, which show no page mark.
  const bareIds = useWorkspaceState((state) => {
    const bare = bareRows(state.pages);
    return databaseRows(state.pages, databaseId)
      .filter((row) => bare.has(row.id))
      .map((row) => row.id);
  }, sameItems);
  const bare = useMemo(() => new Set(bareIds), [bareIds]);
  // The row open in the side peek, when it is one of these.
  const peeked = useWorkspaceState((state) => {
    const row = peekPageId ? state.pages[peekPageId] : undefined;
    return row && row.parent_id === databaseId && !row.archived ? row.id : null;
  });
  const config = database?.database;
  const view = config ? activeView(config, preferences.database_views[databaseId]) : null;
  const properties = useMemo(() => config?.properties ?? [], [config]);
  /* Every row's pictures are where the database's readers can reach them,
     whichever view is open: shared from here or from any page above, the
     database's space changes, and the pictures follow. */
  const space = useWorkspaceState((state) => spaceOfPage(state.pages, databaseId));
  useHomedImages(allRows, properties, space);
  useHomedCovers(allRows, space);

  /* A write that leaves every row where the view had it — a value it does
     not sort or filter by — puts the rows it changed in their places, rather
     than sorting every row again for it. */
  const shownRef = useRef<{
    allRows: readonly NotePage[];
    view: View;
    properties: DatabaseProperty[];
    query: string;
    rows: NotePage[];
  } | null>(null);
  const rows = useMemo(() => {
    if (!config || !view) return [];
    const last = shownRef.current;
    const kept =
      last && last.view === view && last.properties === properties && last.query === deferredQuery
        ? viewRowsAfter(last.allRows, last.rows, allRows, view, properties, deferredQuery)
        : null;
    const next = kept ?? viewRows(allRows, view, properties, deferredQuery);
    shownRef.current = { allRows, view, properties, query: deferredQuery, rows: next };
    return next;
  }, [allRows, config, deferredQuery, properties, view]);

  const viewId = view?.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useEffect(() => {
    // Scroll the strip by hand rather than `scrollIntoView`, which would also
    // scroll the document to bring an inline database into view — moving the
    // page under the reader because someone else switched a view.
    const strip = tabsRef.current;
    const tab = strip?.querySelector<HTMLElement>(".view-tab.is-active");
    if (!strip || !tab) return;
    const left = tab.offsetLeft - strip.offsetLeft;
    const right = left + tab.offsetWidth;
    if (left < strip.scrollLeft) strip.scrollLeft = left - 8;
    else if (right > strip.scrollLeft + strip.clientWidth)
      strip.scrollLeft = right - strip.clientWidth + 8;
  }, [viewId, config?.views.length]);

  const pendingColumn = menu?.kind === "column" && !menu.anchor ? menu.column : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useLayoutEffect(() => {
    if (!pendingColumn) return;
    const head = rootRef.current?.querySelector<HTMLElement>(
      `th[data-column="${CSS.escape(pendingColumn)}"]`,
    );
    if (head) {
      revealColumn(head);
      setMenu({ kind: "column", column: pendingColumn, anchor: rectOf(head) });
    } else if (properties.some((property) => property.id === pendingColumn)) {
      // Made, but not drawn as a column here (not a table): nothing to open under.
      setMenu(null);
    }
  }, [pendingColumn, properties]);

  /* A column's menu stays only as long as its column: one someone else
     deleted, or that undo took back, closes. */
  const columnMenu =
    menu?.kind === "column" && menu.anchor ? { column: menu.column, anchor: menu.anchor } : null;
  const menuColumn = columnMenu?.column ?? null;
  const columnGone = Boolean(
    menuColumn &&
    menuColumn !== TITLE_COLUMN &&
    !properties.some((property) => property.id === menuColumn),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the browser interaction in sync with the active editor view.
  useEffect(() => {
    if (columnGone) setMenu(null);
  }, [columnGone]);

  if (!database || !config || !view) return null;

  const filterable = properties.filter(canFilterBy);
  const filterProperty = view.filter
    ? properties.find((property) => property.id === view.filter?.property_id)
    : undefined;
  const titleLabel = titleName(config);
  /* The columns a view can be sorted by — the row names first, as in its
     table — and the keys it is sorted by now, first key first. */
  const sortColumns: SortColumn[] = [
    { id: TITLE_COLUMN, label: titleLabel, icon: <TitleIcon icon={config.title_icon} /> },
    ...properties.filter(sortable).map((property) => ({
      id: property.id,
      label: propertyName(property),
      icon: <PropertyIcon property={property} />,
    })),
  ];
  const sorts = viewSorts(view, properties);
  const sortNames = sorts.map(
    (sort) => sortColumns.find((column) => column.id === sort.property_id)?.label ?? "",
  );
  // One key names its column, as Notion's chip does; several say how many.
  const sortLabel = sorts.length > 1 ? `${sorts.length} sorts` : sortNames[0];
  const sortTitle = sorts.length ? `Sorted by ${sortNames.join(", then ")}` : "Sort";
  const menuView =
    menu?.kind === "view" ? config.views.find((item) => item.id === menu.viewId) : undefined;
  const menuProperty =
    menuColumn && menuColumn !== TITLE_COLUMN
      ? properties.find((property) => property.id === menuColumn)
      : undefined;
  const newPropertyId = () => createId("property");
  /* Minimal is a table's way of being drawn; the same view turned into a
     board keeps the setting for when it is a table again. */
  const minimal = view.kind === "table" && Boolean(view.minimal);
  const quiet = minimal && variant === "inline" && !menu && !searchOpen && !query && !view.filter;
  /* Minimized, the toolbar is its settings alone, as Notion's: Filter, Sort
     and Search fold away behind the chevron that brings them back. A search
     is cleared as they go, so no hidden words keep rows out of sight. */
  const minimized = Boolean(view.tools_minimized);
  const foldTools = () => {
    if (!minimized) {
      setQuery("");
      setSearchOpen(false);
    }
    saveView({ ...view, tools_minimized: !minimized });
  };

  const saveConfig = (next: DatabaseConfig) => updatePage(databaseId, { database: next });
  const saveView = (next: View) => saveConfig(withView(config, next));
  const openView = (viewId: string) =>
    setPreference("database_views", { ...preferences.database_views, [databaseId]: viewId });

  const addView = (kind: DatabaseViewKind) => {
    const created = createView(createId("view"), kind, config, newPropertyId);
    saveConfig(created.config);
    openView(created.view.id);
    setMenu(null);
  };

  const changeLayout = (target: View, kind: DatabaseViewKind) => {
    saveConfig(changeViewKind(target, kind, config, newPropertyId).config);
  };

  const setProperty = (row: NotePage, propertyId: string, value: PropertyValue) =>
    updatePage(row.id, rowValues(row, { [propertyId]: value }));
  const addOption = (propertyId: string, name: string) => {
    if (!readOnly) saveConfig(withOption(config, propertyId, name));
  };
  const recolor = (propertyId: string, name: string, color: OptionColor) => {
    if (!readOnly) saveConfig(recolorOption(config, propertyId, name, color));
  };

  const addRow = (
    values: Record<string, PropertyValue> = {},
    open: "peek" | "cell" | "card" = view.kind === "table" || view.kind === "list"
      ? "cell"
      : "peek",
  ) => {
    if (readOnly) return;
    const id = createPage(databaseId, "document", { select: false });
    if (!id) return;
    const seeded: Record<string, PropertyValue> = { ...values };
    if (view.filter && filterProperty && !(filterProperty.id in seeded)) {
      seeded[filterProperty.id] =
        filterProperty.type === "multi_select" ? [view.filter.value] : view.filter.value;
    }
    if (view.kind === "calendar") {
      const date = calendarProperty(view, properties);
      if (date && !(date.id in seeded)) seeded[date.id] = isoDate(new Date());
    }
    const created = document?.state.pages[id];
    if (created && Object.keys(seeded).length) {
      updatePage(created.id, rowValues(created, seeded));
    }
    if (open === "cell" || open === "card") setRenaming({ id, caret: "end" });
    else openPeek(id);
  };

  /* A column made — at the end, from "Add property", or beside another,
     from its menu — opens its own menu next, its name selected. */
  const addColumn = (type: PropertyType, index: number) => {
    if (readOnly) return;
    const made = insertProperty(config, newPropertyId(), type, index);
    saveConfig(made.config);
    setMenu({ kind: "column", column: made.property.id, anchor: null });
  };

  const insertColumn = (column: string, side: "left" | "right") => {
    const at =
      column === TITLE_COLUMN ? 0 : properties.findIndex((property) => property.id === column);
    if (at < 0) return;
    addColumn("text", column === TITLE_COLUMN || side === "left" ? at : at + 1);
  };

  /* A copy carries its column's values, as Notion's does: they live on the
     rows, so each row that has one is written — one step to undo. */
  const duplicateColumn = (propertyId: string) => {
    if (readOnly) return;
    const copied = duplicateProperty(config, propertyId, newPropertyId());
    if (!copied) return;
    saveConfig(copied.config);
    for (const { id, patch } of copiedColumn(allRows, propertyId, copied.property))
      updatePage(id, patch);
  };

  const saveSorts = (next: ViewSort[]) => {
    saveView(withSorts(view, next));
    // The last key taken away, the panel has nothing left to show.
    if (!next.length) setMenu(null);
  };

  /* A status's options, edited from its column's menu. Rows hold an option's
     name, so a rename or a delete writes the rows holding it too — in the
     same step as the option, so one undo takes both back. */
  const writeRows = (propertyId: string, writes: RowWrite[]) => {
    const byId = new Map(allRows.map((row) => [row.id, row]));
    for (const write of writes) {
      const row = byId.get(write.rowId);
      if (row) setProperty(row, propertyId, write.value);
    }
  };
  const statusEditing = (propertyId: string): StatusEditing => ({
    add: (group, name) => {
      const made = readOnly
        ? null
        : addStatusOption(config, propertyId, group, name, createId("status"));
      if (made) saveConfig(made.config);
      return Boolean(made);
    },
    rename: (optionId, name) => {
      const renamed = readOnly
        ? null
        : renameStatusOption(config, propertyId, optionId, name, allRows);
      if (!renamed) return false;
      saveConfig(renamed.config);
      writeRows(propertyId, renamed.writes);
      return true;
    },
    recolor: (optionId, color) =>
      saveConfig(recolorStatusOption(config, propertyId, optionId, color)),
    move: (optionId, group, index) =>
      saveConfig(moveStatusOption(config, propertyId, optionId, group, index)),
    makeDefault: (optionId) => saveConfig(setDefaultStatus(config, propertyId, optionId)),
    remove: (optionId) => {
      const removed = readOnly ? null : removeStatusOption(config, propertyId, optionId, allRows);
      if (!removed) return;
      saveConfig(removed.config);
      writeRows(propertyId, removed.writes);
    },
  });

  const board = view.kind === "board" ? boardProperty(view, properties) : undefined;
  const dates = view.kind === "calendar" ? calendarProperty(view, properties) : undefined;
  // The side peek is the window's; this database marks the row it shows, if
  // it is one of this database's.
  // A row opens beside, in the side peek; asked for whole (⌘/Ctrl), it is
  // the page, as the peek's own "Open as full page" makes it.
  const openRow = (id: string, full?: boolean) => {
    if (!full) {
      openPeek(id);
      return;
    }
    selectPage(id);
    closePeek();
  };
  const layoutProps: LayoutProps = {
    rows,
    properties,
    bare,
    peekId: peeked,
    onOpen: openRow,
    onAdd: addRow,
    readOnly,
  };

  /* A row's own menu, from a right-click on it in any view: Open — the row
     as the page it is — and Delete. */
  const menuRow = menu?.kind === "row" ? allRows.find((row) => row.id === menu.rowId) : undefined;
  const rowMenu = (event: ReactMouseEvent<HTMLElement>) => {
    const target = event.target as Element;
    // Words being typed keep the browser's own menu: copy, paste, spelling.
    if (readOnly || target.closest("input, textarea, [contenteditable='true']")) return;
    const rowId = target.closest<HTMLElement>("[data-page-id]")?.dataset.pageId;
    if (!rowId || !allRows.some((row) => row.id === rowId)) return;
    event.preventDefault();
    setRenaming(null);
    setMenu({ kind: "row", rowId, anchor: pointRect(event.clientX, event.clientY) });
  };
  const rename = (row: NotePage, name: InlineContent) => updatePage(row.id, titleFields(name));

  const moveRows = (ids: string[], targetId: string, place: RowPlace, unsort: boolean) => {
    if (readOnly || !document || !platform) return;
    const writes: WorkspaceMutation[] = reorderedRows(rows, ids, targetId, place).map(
      ({ id, row_order }) => ({ type: "set", path: ["pages", id, "row_order"], value: row_order }),
    );
    if (unsort) {
      const author = { id: platform.bootstrap.user.id, name: platform.bootstrap.user.displayName };
      writes.unshift(
        ...pagePatchWrites(
          document.state,
          databaseId,
          { database: withView(config, withSorts(view, [])) },
          author,
        ),
      );
    }
    if (writes.length) commitWrites(writes);
  };
  const dropRows = (ids: string[], targetId: string, place: RowPlace, anchor: AnchorRect) => {
    if (sorts.length) setMenu({ kind: "reorder", anchor, ids, targetId, place });
    else moveRows(ids, targetId, place, false);
  };
  // Picked rows to the trash, together: one step of undo.
  const deleteRows = (ids: string[]) => {
    if (readOnly || !ids.length) return;
    if (peekPageId && ids.includes(peekPageId)) closePeek();
    commitWrites(ids.flatMap(trashWrites));
  };
  const cardEditing: CardEditing = {
    renamingId: renaming?.id ?? null,
    onStartRename: (id) => setRenaming({ id, caret: "all" }),
    onStopRename: () => setRenaming(null),
    onRename: rename,
    onAddInline: (values) => addRow(values, "card"),
  };
  const rowRenaming: RowRenaming = {
    renamingId: renaming?.id ?? null,
    renameCaret: renaming?.caret ?? "end",
    onStartRename: (id, caret = "all") => {
      if (!readOnly) setRenaming({ id, caret });
    },
    onStopRename: () => setRenaming(null),
    onRename: rename,
  };

  /* The tabs — the narrow database's one switch, or the strip — only once
     there is a second view: one view needs no tab to say which it is. */
  const tabs =
    config.views.length > 1 ? (
      <>
        <button
          type="button"
          className="db__view-switch"
          aria-haspopup="menu"
          aria-label={`View: ${view.name || viewKindLabel(view.kind)}`}
          onClick={(event) => setMenu({ kind: "views", anchor: rectOf(event.currentTarget) })}
        >
          <ViewIcon kind={view.kind} />
          <span className="view-tab__name">{view.name || viewKindLabel(view.kind)}</span>
          <ChevronDown size={14} />
        </button>
        <div
          className="db__views"
          role="tablist"
          aria-label="Views"
          ref={(node) => {
            tabsRef.current = node;
            viewTabs.ref.current = node;
          }}
          onKeyDown={viewTabs.onKeyDown}
          onFocus={viewTabs.onFocus}
        >
          {config.views.map((item) => {
            const active = item.id === view.id;
            return (
              <button
                type="button"
                role="tab"
                key={item.id}
                id={`${panelId}-${item.id}`}
                aria-selected={active}
                aria-controls={active ? panelId : undefined}
                aria-haspopup={active ? "menu" : undefined}
                className={`view-tab ${active ? "is-active" : ""}`}
                // Notion's grammar: a tab you are not on switches to it; the
                // tab you ARE on opens its settings. Right-click does the
                // latter from anywhere.
                onClick={(event) => {
                  if (!active) openView(item.id);
                  else if (!readOnly)
                    setMenu({ kind: "view", viewId: item.id, anchor: rectOf(event.currentTarget) });
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  if (!readOnly)
                    setMenu({ kind: "view", viewId: item.id, anchor: rectOf(event.currentTarget) });
                }}
              >
                <ViewIcon kind={item.kind} />
                <span className="view-tab__name">{item.name || viewKindLabel(item.kind)}</span>
              </button>
            );
          })}
          <Tooltip label="Add a view">
            <button
              type="button"
              className="view-tab view-tab--add"
              aria-label="Add a view"
              onClick={(event) =>
                setMenu({ kind: "add-view", anchor: rectOf(event.currentTarget) })
              }
            >
              <Plus size={15} />
            </button>
          </Tooltip>
        </div>
      </>
    ) : null;
  // The tools stay in sight while one of them is in use.
  const toolsHeld =
    (!minimized && (Boolean(view.filter) || sorts.length > 0 || searchOpen || Boolean(query))) ||
    menu !== null;

  let layout;
  if (view.kind === "board" && board) {
    layout = (
      <BoardLayout
        key={view.id}
        {...layoutProps}
        {...cardEditing}
        property={board}
        limit={loadLimit(view)}
        onMove={(row, value) => setProperty(row, board.id, value)}
      />
    );
  } else if (view.kind === "list") {
    layout = (
      <ListLayout
        key={view.id}
        {...layoutProps}
        {...rowRenaming}
        onAddInline={() => addRow({}, "cell")}
        titleLabel={titleLabel}
        limit={loadLimit(view)}
        onLoadLimit={(anchor) => setMenu({ kind: "load-limit", anchor })}
      />
    );
  } else if (view.kind === "gallery") {
    layout = (
      <GalleryLayout
        key={view.id}
        {...layoutProps}
        {...cardEditing}
        limit={loadLimit(view)}
        onLoadLimit={(anchor) => setMenu({ kind: "load-limit", anchor })}
        properties={cardProperties(view, properties)}
        preview={cardPreview(view, properties)}
      />
    );
  } else if (view.kind === "calendar" && dates) {
    layout = <CalendarLayout {...layoutProps} property={dates} />;
  } else {
    layout = (
      <TableLayout
        key={view.id}
        {...layoutProps}
        {...rowRenaming}
        onAddInline={() => addRow({}, "cell")}
        onSetProperty={setProperty}
        onAddOption={addOption}
        onRecolorOption={recolor}
        onAddProperty={(anchor) => setMenu({ kind: "property", anchor })}
        minimal={minimal}
        view={view}
        titleLabel={titleLabel}
        titleIcon={config.title_icon}
        menuColumn={menuColumn}
        onColumnMenu={(column, anchor) => setMenu({ kind: "column", column, anchor })}
        onResize={(column, width) => saveView(withColumnWidth(view, column, width))}
        onMoveColumn={(column, slot) => saveConfig(moveProperty(config, column, slot))}
        onLoadLimit={(anchor) => setMenu({ kind: "load-limit", anchor })}
        onMoveRows={dropRows}
        onDeleteRows={deleteRows}
        onRowMenu={(rowId, anchor) => {
          setRenaming(null);
          setMenu({ kind: "row", rowId, anchor });
        }}
      />
    );
  }

  return (
    <div
      ref={rootRef}
      className={`dbv dbv--${variant} ${readOnly ? "dbv--readonly" : ""} ${minimal ? "dbv--minimal" : ""} ${quiet ? "dbv--quiet" : ""}`}
      onContextMenu={rowMenu}
    >
      <div className={`db__toolbar ${toolsHeld ? "is-held" : ""}`}>
        {title ? <div className="db__title">{title}</div> : <div className="db__tabs">{tabs}</div>}
        <div className="db__tools">
          {readOnly ? null : (
            <Tooltip label={minimized ? "Expand" : "Minimize"}>
              <button
                type="button"
                className="db__tool db__fold"
                aria-label={minimized ? "Expand" : "Minimize"}
                onClick={foldTools}
              >
                {minimized ? <ChevronsLeft size={16} /> : <ChevronsRight size={16} />}
              </button>
            </Tooltip>
          )}
          {minimized ? null : (
            <>
              {filterable.length && !readOnly ? (
                <Tooltip
                  label={
                    view.filter
                      ? `${filterProperty ? propertyName(filterProperty) : ""}: ${view.filter.value}`
                      : "Filter"
                  }
                >
                  <button
                    type="button"
                    className={`db__tool ${view.filter ? "is-on" : ""}`}
                    aria-label={
                      view.filter
                        ? `Filtered by ${filterProperty ? propertyName(filterProperty) : ""}: ${view.filter.value}`
                        : "Filter"
                    }
                    onClick={(event) =>
                      setMenu({ kind: "filter", anchor: rectOf(event.currentTarget) })
                    }
                  >
                    <Filter size={15} />
                    {view.filter ? (
                      <span className="db__tool-label">{view.filter.value}</span>
                    ) : null}
                  </button>
                </Tooltip>
              ) : null}
              {readOnly ? null : (
                <Tooltip label={sortTitle}>
                  <button
                    type="button"
                    className={`db__tool ${sorts.length ? "is-on" : ""}`}
                    aria-label={sortTitle}
                    onClick={(event) =>
                      setMenu({ kind: "sort", anchor: rectOf(event.currentTarget) })
                    }
                  >
                    {/* Sorted, the arrow is the first key's direction, as on
                        Notion's sort chip. */}
                    {!sorts.length ? (
                      <ArrowDownAZ size={15} />
                    ) : sorts[0]!.direction === "desc" ? (
                      <ArrowDown size={15} />
                    ) : (
                      <ArrowUp size={15} />
                    )}
                    {sorts.length ? <span className="db__tool-label">{sortLabel}</span> : null}
                  </button>
                </Tooltip>
              )}
              {/* Search sits right after Sort (Winston, round 60). The box opens
                  out of the button. */}
              <input
                ref={searchRef}
                className={`db__search ${searchOpen ? "is-open" : ""}`}
                value={query}
                aria-label="Search this database"
                placeholder="Search…"
                tabIndex={searchOpen ? 0 : -1}
                onChange={(event) => setQuery(event.target.value)}
                onBlur={() => {
                  if (!query) setSearchOpen(false);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Escape" || imeComposing(event)) return;
                  setQuery("");
                  setSearchOpen(false);
                }}
              />
              <Tooltip label="Search">
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Search this database"
                  onClick={() => {
                    setSearchOpen((open) => !open);
                    window.setTimeout(() => searchRef.current?.focus(), 60);
                  }}
                >
                  <Search size={16} />
                </button>
              </Tooltip>
            </>
          )}
          {readOnly ? (
            variant === "inline" ? (
              <Tooltip label="Open as full page">
                <button
                  type="button"
                  className="db__tool"
                  aria-label="Open as full page"
                  onClick={() => selectPage(databaseId)}
                >
                  <ArrowUpRight size={16} />
                </button>
              </Tooltip>
            ) : null
          ) : (
            <Tooltip label="View and database settings">
              <button
                type="button"
                className={`db__tool ${menu?.kind === "view" && menu.viewId === view.id ? "is-open" : ""}`}
                aria-label="View and database settings"
                aria-haspopup="menu"
                onClick={(event) =>
                  setMenu({ kind: "view", viewId: view.id, anchor: rectOf(event.currentTarget) })
                }
              >
                <MoreHorizontal size={16} />
              </button>
            </Tooltip>
          )}
        </div>
      </div>
      {title && tabs ? (
        <div className="db__toolbar db__toolbar--tabs">
          <div className="db__tabs">{tabs}</div>
        </div>
      ) : null}

      <div
        className="db__panel"
        role={tabs ? "tabpanel" : undefined}
        id={panelId}
        aria-labelledby={tabs ? `${panelId}-${view.id}` : undefined}
      >
        {layout}
      </div>

      {columnMenu && menuColumn && (menuColumn === TITLE_COLUMN || menuProperty) ? (
        <PropertyMenu
          key={menuColumn}
          anchor={columnMenu.anchor}
          databaseId={databaseId}
          property={menuProperty ?? null}
          name={menuProperty ? menuProperty.name : (config.title_name ?? titleLabel)}
          placeholder={menuProperty ? PROPERTY_LABELS[menuProperty.type] : "Name"}
          icon={menuProperty ? menuProperty.icon : config.title_icon}
          sort={sorts.find((sort) => sort.property_id === menuColumn)?.direction}
          wrap={
            menuColumn === TITLE_COLUMN || menuProperty?.type === "text"
              ? columnWraps(view, menuColumn)
              : undefined
          }
          statusEditing={
            menuProperty?.type === "status" ? statusEditing(menuProperty.id) : undefined
          }
          onRename={(name) => saveConfig(renameProperty(config, menuColumn, name))}
          onIcon={(icon) => saveConfig(setPropertyIcon(config, menuColumn, icon))}
          onChangeType={(type) => saveConfig(changePropertyType(config, menuColumn, type, allRows))}
          onSort={(direction) => saveView(sortByColumn(view, properties, menuColumn, direction))}
          onWrap={(wraps) => saveView(withColumnWrap(view, menuColumn, wraps))}
          onInsert={(side) => insertColumn(menuColumn, side)}
          onDuplicate={() => duplicateColumn(menuColumn)}
          onDelete={() => saveConfig(removeProperty(config, menuColumn))}
          onClose={() => setMenu(null)}
        />
      ) : null}

      <Popover
        open={menu?.kind === "row" && Boolean(menuRow)}
        anchor={menu?.kind === "row" ? menu.anchor : null}
        placement="bottom-start"
        label="Row"
        onDismiss={() => setMenu(null)}
      >
        {menuRow ? (
          <MenuList label="Row" autoFocus>
            <MenuItem
              icon={<Maximize2 size={16} />}
              label="Open"
              onSelect={() => {
                setMenu(null);
                openRow(menuRow.id);
              }}
            />
            <MenuDivider />
            <MenuItem
              icon={<Trash2 size={16} />}
              label="Delete"
              tone="danger"
              onSelect={() => {
                setMenu(null);
                if (peekPageId === menuRow.id) closePeek();
                archivePage(menuRow.id);
              }}
            />
          </MenuList>
        ) : (
          <div />
        )}
      </Popover>

      <Popover
        open={menu?.kind === "reorder"}
        anchor={menu?.kind === "reorder" ? menu.anchor : null}
        placement="bottom-start"
        label="Sorted view"
        onDismiss={() => setMenu(null)}
      >
        {menu?.kind === "reorder" ? (
          <MenuList label="Sorted view" autoFocus>
            <MenuItem
              icon={<ArrowDownUp size={16} />}
              label="Remove sort and move"
              onSelect={() => {
                setMenu(null);
                moveRows(menu.ids, menu.targetId, menu.place, true);
              }}
            />
            <MenuItem icon={<X size={16} />} label="Keep sort" onSelect={() => setMenu(null)} />
          </MenuList>
        ) : (
          <div />
        )}
      </Popover>

      <Popover
        open={menu?.kind === "view" && Boolean(menuView)}
        anchor={menu?.kind === "view" ? menu.anchor : null}
        placement="bottom-start"
        role="dialog"
        label="View settings"
        onDismiss={() => setMenu(null)}
      >
        {menuView ? (
          <div className="view-menu">
            {/* One view has no tab to name: the database's name is its name. */}
            {config.views.length > 1 ? (
              <input
                className="view-menu__name"
                value={menuView.name}
                aria-label="View name"
                data-history-field={`view:${menuView.id}`}
                data-page-id={databaseId}
                placeholder={viewKindLabel(menuView.kind)}
                onChange={(event) => saveView({ ...menuView, name: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !imeComposing(event)) setMenu(null);
                }}
              />
            ) : null}
            <MenuList label="View settings" autoFocus={config.views.length <= 1}>
              <div className="menu__section-title">Layout</div>
              {VIEW_KINDS.map((kind) => (
                <MenuItem
                  key={kind}
                  icon={<ViewIcon kind={kind} size={16} />}
                  label={viewKindLabel(kind)}
                  selected={menuView.kind === kind}
                  onSelect={() => changeLayout(menuView, kind)}
                />
              ))}
              {menuView.kind === "board" && groupableProperties(properties).length > 1 ? (
                <>
                  <div className="menu__section-title">Group by</div>
                  {groupableProperties(properties).map((property) => (
                    <MenuItem
                      key={property.id}
                      icon={<PropertyIcon property={property} />}
                      label={propertyName(property)}
                      selected={boardProperty(menuView, properties)?.id === property.id}
                      onSelect={() => saveView({ ...menuView, group_by: property.id })}
                    />
                  ))}
                </>
              ) : null}
              {menuView.kind === "calendar" &&
              properties.filter((property) => property.type === "date").length > 1 ? (
                <>
                  <div className="menu__section-title">Show by</div>
                  {properties
                    .filter((property) => property.type === "date")
                    .map((property) => (
                      <MenuItem
                        key={property.id}
                        icon={<PropertyIcon property={property} />}
                        label={propertyName(property)}
                        selected={calendarProperty(menuView, properties)?.id === property.id}
                        onSelect={() => saveView({ ...menuView, date_by: property.id })}
                      />
                    ))}
                </>
              ) : null}
              {menuView.kind === "gallery" ? (
                <GallerySettings view={menuView} properties={properties} onChange={saveView} />
              ) : null}
              <MenuDivider />
              <MenuItem
                icon={<Copy size={16} />}
                label="Duplicate view"
                onSelect={() => {
                  const copied = duplicateView(config, menuView.id, createId("view"));
                  if (!copied) return;
                  saveConfig(copied.config);
                  openView(copied.view.id);
                  setMenu(null);
                }}
              />
              {config.views.length > 1 ? (
                <MenuItem
                  icon={<Trash2 size={16} />}
                  label="Delete view"
                  tone="danger"
                  onSelect={() => {
                    const next = removeView(config, menuView.id);
                    if (!next) return;
                    saveConfig(next);
                    setMenu(null);
                  }}
                />
              ) : (
                <MenuItem
                  icon={<Plus size={16} />}
                  label="Add a view"
                  onSelect={() => {
                    if (menu?.anchor) setMenu({ kind: "add-view", anchor: menu.anchor });
                  }}
                />
              )}
              <MenuDivider />
              {menuView.kind === "table" ? (
                <MenuItem
                  icon={<Minimize2 size={16} />}
                  label="Minimal table"
                  selected={Boolean(menuView.minimal)}
                  onSelect={() => saveView({ ...menuView, minimal: !menuView.minimal })}
                />
              ) : null}
              {variant === "inline" ? (
                <MenuItem
                  icon={<ArrowUpRight size={16} />}
                  label="Open as full page"
                  onSelect={() => {
                    setMenu(null);
                    selectPage(databaseId);
                  }}
                />
              ) : null}
              {document
                ? (() => {
                    const convertible = databaseConvertible(document.state.pages, databaseId);
                    const turn = async (as: "table" | "list") => {
                      setMenu(null);
                      if (!platform) return;
                      // Its rows go whole, paragraphs and all: read first.
                      const release = await document.loadSubtree(databaseId);
                      const done = databaseToBlocks(
                        document.state.pages,
                        databaseId,
                        as,
                        view,
                        {
                          page: (kind) => createId(kind),
                          block: () => createId("block"),
                          property: () => createId("property"),
                          view: () => createId("view"),
                          column: () => createId("col"),
                          row: () => createId("row"),
                        },
                        {
                          now: new Date().toISOString(),
                          author: platform.bootstrap.user.displayName,
                        },
                        ordersBetween,
                      );
                      if ("refusal" in done) toast(done.refusal, "error");
                      else commitWrites(done.mutations);
                      release();
                    };
                    if (convertible.table && convertible.list) return null;
                    return (
                      <>
                        <div className="menu__section-title">Turn into</div>
                        {convertible.table ? null : (
                          <MenuItem
                            icon={<Table size={16} />}
                            label="Table"
                            onSelect={() => void turn("table")}
                          />
                        )}
                        {convertible.list ? null : (
                          <MenuItem
                            icon={<List size={16} />}
                            label="List"
                            onSelect={() => void turn("list")}
                          />
                        )}
                      </>
                    );
                  })()
                : null}
            </MenuList>
          </div>
        ) : (
          <div />
        )}
      </Popover>

      <Popover
        open={menu?.kind === "views"}
        anchor={menu?.kind === "views" ? menu.anchor : null}
        placement="bottom-start"
        label="Views"
        onDismiss={() => setMenu(null)}
      >
        <MenuList label="Views" autoFocus>
          <div className="menu__section-title">Views</div>
          {config.views.map((item) => (
            <MenuItem
              key={item.id}
              icon={<ViewIcon kind={item.kind} size={16} />}
              label={item.name || viewKindLabel(item.kind)}
              selected={item.id === view.id}
              onSelect={() => {
                openView(item.id);
                setMenu(null);
              }}
            />
          ))}
          <MenuDivider />
          <MenuItem
            icon={<SlidersHorizontal size={16} />}
            label="Edit this view"
            onSelect={() => {
              if (menu?.anchor) setMenu({ kind: "view", viewId: view.id, anchor: menu.anchor });
            }}
          />
          <MenuItem
            icon={<Plus size={16} />}
            label="Add a view"
            onSelect={() => {
              if (menu?.anchor) setMenu({ kind: "add-view", anchor: menu.anchor });
            }}
          />
        </MenuList>
      </Popover>

      <Popover
        open={menu?.kind === "add-view"}
        anchor={menu?.kind === "add-view" ? menu.anchor : null}
        placement="bottom-start"
        label="Add a view"
        onDismiss={() => setMenu(null)}
      >
        <MenuList label="Add a view" autoFocus>
          <div className="menu__section-title">Add a view</div>
          {VIEW_KINDS.map((kind) => (
            <MenuItem
              key={kind}
              icon={<ViewIcon kind={kind} size={16} />}
              label={viewKindLabel(kind)}
              onSelect={() => addView(kind)}
            />
          ))}
        </MenuList>
      </Popover>

      <Popover
        open={menu?.kind === "filter"}
        anchor={menu?.kind === "filter" ? menu.anchor : null}
        placement="bottom-end"
        label="Filter"
        onDismiss={() => setMenu(null)}
      >
        <MenuList label="Filter" autoFocus>
          {filterable.map((property) => (
            <div key={property.id} className="menu__group">
              <div className="menu__section-title">{propertyName(property)}</div>
              {propertyOptions(property).map((option) => (
                <MenuItem
                  key={option}
                  label={option}
                  selected={
                    view.filter?.property_id === property.id && view.filter.value === option
                  }
                  onSelect={() => {
                    saveView({ ...view, filter: { property_id: property.id, value: option } });
                    setMenu(null);
                  }}
                />
              ))}
            </div>
          ))}
          <MenuDivider />
          <MenuItem
            icon={<X size={16} />}
            label="Clear filter"
            disabled={!view.filter}
            onSelect={() => {
              const { filter: _filter, ...next } = view;
              saveView(next);
              setMenu(null);
            }}
          />
        </MenuList>
      </Popover>

      <Popover
        open={menu?.kind === "sort"}
        anchor={menu?.kind === "sort" ? menu.anchor : null}
        placement="bottom-end"
        label="Sort"
        onDismiss={() => setMenu(null)}
      >
        {/* Unsorted, Sort is the list of what to sort by; sorted, it is the
            view's sorts, as Notion's panel. */}
        {sorts.length ? (
          <SortPanel sorts={sorts} columns={sortColumns} onChange={saveSorts} />
        ) : (
          <MenuList label="Sort by" autoFocus>
            <div className="menu__section-title">Sort by</div>
            {sortColumns.map((column) => (
              <MenuItem
                key={column.id}
                icon={column.icon}
                label={column.label}
                onSelect={() =>
                  saveView(withSorts(view, [{ property_id: column.id, direction: "asc" }]))
                }
              />
            ))}
          </MenuList>
        )}
      </Popover>

      <Popover
        open={menu?.kind === "load-limit"}
        anchor={menu?.kind === "load-limit" ? menu.anchor : null}
        placement="bottom-start"
        label="Load limit"
        onDismiss={() => setMenu(null)}
      >
        <MenuList label="Load limit" autoFocus>
          <div className="menu__section-title">Load limit</div>
          {LOAD_LIMITS.map((count) => (
            <MenuItem
              key={count}
              label={`${count} pages`}
              selected={loadLimit(view) === count}
              onSelect={() => {
                saveView({ ...view, load_limit: count });
                setMenu(null);
              }}
            />
          ))}
        </MenuList>
      </Popover>

      <Popover
        open={menu?.kind === "property"}
        anchor={menu?.kind === "property" ? menu.anchor : null}
        placement="bottom-start"
        label="Add property"
        onDismiss={() => setMenu(null)}
      >
        <MenuList label="Property type" autoFocus>
          {PROPERTY_TYPES.map((type) => (
            <MenuItem
              key={type}
              icon={<TypeIcon type={type} />}
              label={PROPERTY_LABELS[type]}
              onSelect={() => addColumn(type, properties.length)}
            />
          ))}
        </MenuList>
      </Popover>
    </div>
  );
}
