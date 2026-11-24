import {
  CalendarDays,
  ChevronRight,
  Columns3,
  Database,
  Images,
  LayoutGrid,
  LayoutList,
} from "lucide-react";
import { useId, useState } from "react";
import type { LucideIcon } from "lucide-react";
import { useCaretListbox } from "../../hooks/useCaretListbox.ts";
import type { BlockKind, DatabaseViewKind } from "../../core/types.ts";
import { BLOCK_DEFINITIONS, DatabaseIcon, PageIcon } from "./block-registry.tsx";

/** Basic blocks appear immediately; tables, groups, sub-pages and databases fold under More. */
type CommandGroup = "Basic" | "More";

const MORE_KINDS = new Set<BlockKind>(["table", "group"]);

export interface Command {
  id: string;
  label: string;
  /** The Markdown that writes it too, shown beside it: `[]` for a to-do. */
  hint?: string | undefined;
  icon: LucideIcon;
  group: CommandGroup;
  aliases: string[];
  kind?: BlockKind | undefined;
  /** `page` leaves a child page; `database-inline` draws a new database right
   *  here, opening on `view`; `database-page` makes a full-page database and
   *  leaves a link to it, which is what `/database` used to do. */
  action?: "page" | "database-inline" | "database-page" | "gallery" | undefined;
  view?: DatabaseViewKind | undefined;
}

const COMMANDS: Command[] = [
  ...BLOCK_DEFINITIONS.flatMap((definition) =>
    definition.slash
      ? [
          {
            id: definition.kind,
            label: definition.label,
            icon: definition.icon,
            group: MORE_KINDS.has(definition.kind) ? ("More" as const) : ("Basic" as const),
            aliases: definition.slash.aliases,
            kind: definition.kind,
            ...(definition.shortcuts[0] ? { hint: definition.shortcuts[0] } : {}),
          },
        ]
      : [],
  ),
  {
    id: "sub-page",
    label: "Page",
    icon: PageIcon,
    group: "More",
    aliases: ["subpage", "child", "doc"],
    action: "page",
  },
  {
    id: "gallery",
    label: "Gallery",
    icon: Images,
    group: "More",
    aliases: ["images", "pictures", "photos", "media", "grid"],
    action: "gallery",
  },
  {
    id: "table-view",
    label: "Table view",
    icon: DatabaseIcon,
    group: "More",
    aliases: ["table", "database", "inline", "grid", "spreadsheet"],
    action: "database-inline",
    view: "table",
  },
  {
    id: "board-view",
    label: "Board view",
    icon: Columns3,
    group: "More",
    aliases: ["board", "kanban", "status", "database"],
    action: "database-inline",
    view: "board",
  },
  {
    id: "list-view",
    label: "List view",
    icon: LayoutList,
    group: "More",
    aliases: ["list", "rows"],
    action: "database-inline",
    view: "list",
  },
  {
    id: "gallery-view",
    label: "Gallery view",
    icon: LayoutGrid,
    group: "More",
    aliases: ["gallery", "cards", "grid"],
    action: "database-inline",
    view: "gallery",
  },
  {
    id: "calendar-view",
    label: "Calendar view",
    icon: CalendarDays,
    group: "More",
    aliases: ["calendar", "month", "date", "schedule"],
    action: "database-inline",
    view: "calendar",
  },
  {
    id: "database-page",
    label: "Full-page database",
    icon: Database,
    group: "More",
    aliases: ["database", "full page", "collection"],
    action: "database-page",
  },
];

const MORE_PENALTY = 2.5;

/** Ranks a query against a command: a prefix of the label beats a prefix of an
 *  alias, which beats a substring anywhere. Anything else is not a match. */
function score(command: Command, query: string): number {
  if (!query) return 0;
  const label = command.label.toLowerCase();
  if (label.startsWith(query)) return 0;
  if (command.aliases.some((alias) => alias.startsWith(query))) return 1;
  if (label.includes(query)) return 2;
  if (command.aliases.some((alias) => alias.includes(query))) return 3;
  return -1;
}

export function slashCommands(query: string): Command[] {
  const normalized = query.replace(/^\//, "").trim().toLowerCase();
  if (!normalized) return COMMANDS;
  return COMMANDS.map((command) => ({ command, rank: score(command, normalized) }))
    .filter((entry) => entry.rank >= 0)
    .map((entry) =>
      entry.command.group === "More" ? { ...entry, rank: entry.rank + MORE_PENALTY } : entry,
    )
    .toSorted((left, right) => left.rank - right.rank)
    .map((entry) => entry.command);
}

export function SlashMenu({
  commands,
  activeIndex,
  query = "",
  onSelect,
}: {
  commands: Command[];
  activeIndex: number;
  query?: string | undefined;
  onSelect(command: Command): void;
}) {
  const listId = useId();
  const [moreOpen, setMoreOpen] = useState(false);
  const basicItems = commands.filter((command) => command.group === "Basic");
  const moreItems = commands.filter((command) => command.group === "More");
  const normalized = query.replace(/^\//, "").trim();
  const activeCommand = commands[activeIndex];
  const showMore = moreOpen || Boolean(normalized) || activeCommand?.group === "More";

  useCaretListbox(listId, activeCommand ? `${listId}-${activeIndex}` : undefined);
  if (!commands.length) {
    return (
      <div className="menu slash" id={listId}>
        <div className="slash__empty">No results</div>
      </div>
    );
  }

  const renderItem = (command: Command) => {
    const Icon = command.icon;
    const index = commands.indexOf(command);
    return (
      <button
        type="button"
        key={command.id}
        id={`${listId}-${index}`}
        tabIndex={-1}
        role="option"
        aria-selected={index === activeIndex}
        data-slash-index={index}
        className={`menu__item ${index === activeIndex ? "is-active" : ""}`}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => onSelect(command)}
      >
        <span className="menu__icon">
          <Icon size={16} />
        </span>
        <span className="menu__label">{command.label}</span>
        {command.hint ? <kbd className="menu__hint slash__hint">{command.hint}</kbd> : null}
      </button>
    );
  };

  return (
    <div className="menu slash" id={listId} role="listbox" aria-label="Blocks">
      {basicItems.length > 0 ? (
        <div className="menu__section">
          <div className="menu__section-title">Basic</div>
          {basicItems.map(renderItem)}
        </div>
      ) : null}
      {moreItems.length > 0 ? (
        <div className="menu__section">
          {showMore ? (
            <>
              <div className="menu__section-title">More</div>
              {moreItems.map(renderItem)}
            </>
          ) : (
            <button
              type="button"
              tabIndex={-1}
              className="menu__item"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setMoreOpen(true)}
            >
              <span className="menu__icon">
                <ChevronRight size={15} />
              </span>
              <span className="menu__label">More</span>
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}
