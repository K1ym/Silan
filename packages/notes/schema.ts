// @effect-diagnostics globalDate:off -- Notes uses synchronous JavaScript calendar and timestamp operations.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { StoredRun } from "./src/core/stored-runs.ts";

/** Persisted block kinds. Pictures and page links are inline mentions. */
export const BLOCK_KINDS = [
  "text",
  "heading1",
  "heading2",
  "heading3",
  "todo",
  "bullet",
  "numbered",
  "quote",
  "callout",
  "divider",
  "code",
  "file",
  "table",
  "group",
] as const;

/** Notion's nine colours, in the order Notion lists them. A block or a run of
 *  text takes one as its text colour, or — with `_background` — as a
 *  highlight behind it. */
export const COLOR_NAMES = [
  "gray",
  "brown",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "pink",
  "red",
] as const;
export const CONTENT_COLORS = [
  ...COLOR_NAMES,
  ...COLOR_NAMES.map((name) => `${name}_background` as const),
];

/** The gradients a page's cover may be (features/editor/page-decoration.ts). */
export const COVER_IDS = [
  "slate",
  "dawn",
  "moss",
  "tide",
  "orchid",
  "clay",
  "ink",
  "paper",
] as const;

/** What a database's property holds, and the layouts of its views. */
export const PROPERTY_TYPES = [
  "text",
  "number",
  "checkbox",
  "select",
  "multi_select",
  "status",
  "date",
  "person",
  "relation",
  "image",
] as const;
export const VIEW_KINDS = ["table", "board", "list", "gallery", "calendar"] as const;
export const FILTER_OPERATORS = [
  "eq",
  "neq",
  "contains",
  "not_contains",
  "gt",
  "gte",
  "lt",
  "lte",
  "is_empty",
  "is_not_empty",
] as const;
export type FilterOperator = (typeof FILTER_OPERATORS)[number];
export type ViewFilterCombinator = "and" | "or";

export interface ViewFilterRule {
  id: string;
  property_id: string;
  operator: FilterOperator;
  value?: string;
}

export interface ViewFilterGroup {
  combinator: ViewFilterCombinator;
  rules: ViewFilterRule[];
}

/** The member's colour schemes: the system's, or one held. */
export const THEMES = ["system", "light", "dark"] as const;

/** Notion's three faces: Notes' own, a serif, a mono. A page holds one for
 *  everyone who reads it, or "default": its reader's own, from Settings. */
export const FONTS = ["default", "serif", "mono"] as const;

/** How big a page's words are, as each member reads them. */
export const TEXT_SIZES = ["small", "default", "large"] as const;

/** The page list's four views and the file tree's orders: Obsidian's six,
 *  and Notion's own, where pages stand where they were dragged. */
export const SIDEBAR_VIEWS = ["files", "favorites", "shared", "graph"] as const;
export const SIDEBAR_SORTS = [
  "manual",
  "name",
  "name-desc",
  "modified",
  "modified-asc",
  "created",
  "created-asc",
] as const;

/** What a graph shows: the pages around the open one, or all of them. */
export const GRAPH_SCOPES = ["local", "all"] as const;

/** How much history a page keeps: the host retires what is past them. */
export const HISTORY_LIMIT = 20;
export const HISTORY_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const HISTORY_BUDGET_BYTES = 10 * 1024 * 1024;

const boundedString = (max: number) => Schema.String.check(Schema.isMaxLength(max));
const id = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,80}$/));
const optionalId = Schema.optionalKey(id);
// `normalizePage` synthesizes `block_${pageId}_root` (up to 91 chars for an 80-char page ID).
const blockId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,96}$/));
const optionalBlockId = Schema.optionalKey(blockId);
const pageKind = Schema.Literals(["document", "database"]);
const color = Schema.Literals(["", ...CONTENT_COLORS]);
const paragraphKind = Schema.Literals(
  BLOCK_KINDS.filter((kind) => kind !== "table" && kind !== "group"),
);
const date = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/),
  Schema.makeFilter((value) => {
    const time = Date.parse(value);
    return (
      (Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value) ||
      "Expected a calendar date"
    );
  }),
);

const run = Schema.Struct({
  text: boundedString(32000),
  marks: Schema.optionalKey(
    Schema.Struct({
      bold: Schema.optionalKey(Schema.Boolean),
      italic: Schema.optionalKey(Schema.Boolean),
      underline: Schema.optionalKey(Schema.Boolean),
      strike: Schema.optionalKey(Schema.Boolean),
      code: Schema.optionalKey(Schema.Boolean),
      link: Schema.optionalKey(
        Schema.Union([
          Schema.Literal(""),
          boundedString(2048).check(Schema.isPattern(/^(?:https?:\/\/|#)/i)),
        ]),
      ),
      color: Schema.optionalKey(color),
    }),
  ),
  mention: Schema.optionalKey(
    Schema.Union([
      Schema.Struct({ kind: Schema.Literal("page"), page_id: id, block_id: optionalBlockId }),
      Schema.Struct({ kind: Schema.Literal("date"), date }),
    ]),
  ),
});

const paragraph = {
  kind: Schema.optionalKey(paragraphKind),
  text: Schema.optionalKey(boundedString(32000)),
  content: Schema.optionalKey(Schema.Array(run).check(Schema.isMaxLength(500))),
  checked: Schema.optionalKey(Schema.Boolean),
  language: Schema.optionalKey(boundedString(64)),
  color: Schema.optionalKey(color),
  icon: Schema.optionalKey(boundedString(64)),
  target_page_id: optionalId,
  source_file_block_id: optionalBlockId,
  embed_url: Schema.optionalKey(boundedString(2048)),
  width: Schema.optionalKey(Schema.Finite.check(Schema.isBetween({ minimum: 1, maximum: 10000 }))),
};

export const FIND_PAGES_INPUT = Schema.Struct({ query: Schema.optionalKey(boundedString(200)) });
export const EXPORT_MARKDOWN_INPUT = Schema.Struct({ page_id: id, version_id: optionalId });
export const CREATE_PAGE_INPUT = Schema.Struct({
  title: Schema.optionalKey(boundedString(500)),
  icon: Schema.optionalKey(boundedString(64)),
  text: Schema.optionalKey(boundedString(32000)),
  parent_id: optionalId,
  kind: pageKind.pipe(Schema.withDecodingDefaultKey(Effect.succeed("document" as const))),
  view: Schema.optionalKey(Schema.Literals(VIEW_KINDS)),
  expanded: Schema.optionalKey(Schema.Boolean),
}).check(
  Schema.makeFilter(
    (input) =>
      input.view === undefined || input.kind === "database" || "view requires kind database",
  ),
  Schema.makeFilter(
    (input) =>
      input.expanded === undefined ||
      input.parent_id !== undefined ||
      "expanded requires parent_id",
  ),
);
export const CREATE_BLOCK_INPUT = Schema.Struct({
  page_id: id,
  ...paragraph,
  before_id: optionalBlockId,
  after_id: optionalBlockId,
  parent_block_id: optionalBlockId,
}).check(
  Schema.makeFilter(
    (input) => input.text === undefined || input.content === undefined || "Give text or content",
  ),
  Schema.makeFilter(
    (input) =>
      [input.before_id, input.after_id, input.parent_block_id].filter(
        (anchor) => anchor !== undefined,
      ).length <= 1 || "Give at most one block anchor",
  ),
  Schema.makeFilter(
    (input) =>
      input.width === undefined || input.embed_url !== undefined || "width requires embed_url",
  ),
  Schema.makeFilter(
    (input) =>
      input.kind !== "file" ||
      input.source_file_block_id !== undefined ||
      "A file requires source_file_block_id",
  ),
);
export const IMPORT_MARKDOWN_INPUT = Schema.Struct({
  page_id: id,
  markdown: boundedString(100000),
});

export const NOTES_OPERATION_INPUTS = {
  findPages: FIND_PAGES_INPUT,
  exportMarkdown: EXPORT_MARKDOWN_INPUT,
  createPage: CREATE_PAGE_INPUT,
  createBlock: CREATE_BLOCK_INPUT,
  importMarkdown: IMPORT_MARKDOWN_INPUT,
} as const;

export type NotesOperationName = keyof typeof NOTES_OPERATION_INPUTS;
export type FindPagesInput = typeof FIND_PAGES_INPUT.Type;
export type ExportMarkdownInput = typeof EXPORT_MARKDOWN_INPUT.Type;
export type CreatePageInput = typeof CREATE_PAGE_INPUT.Type;
export type CreateBlockInput = typeof CREATE_BLOCK_INPUT.Type;
export type ImportMarkdownInput = typeof IMPORT_MARKDOWN_INPUT.Type;

export interface StoredFile {
  path: string;
  owner: string;
  space?: string;
  name: string;
  size: number;
  type: string;
  width?: number;
  height?: number;
  preview?: string;
}

interface TableRecord {
  columns: Array<{ id: string; width?: number }>;
  rows: Record<string, unknown>;
  header_row?: boolean;
  header_column?: boolean;
}

export interface BlockRecord {
  id: string;
  page: string;
  kind: (typeof BLOCK_KINDS)[number];
  parent_id?: string;
  order: number;
  content: StoredRun[];
  checked?: boolean;
  language?: string;
  color?: (typeof CONTENT_COLORS)[number];
  icon?: string;
  file?: StoredFile;
  name?: string;
  folded?: boolean;
  layout?: "list" | "gallery";
  table?: TableRecord;
  links?: string[];
  database_id?: string;
}

type OptionColor = "default" | (typeof COLOR_NAMES)[number];

interface PropertyRecord {
  id: string;
  name: string;
  type: (typeof PROPERTY_TYPES)[number];
  options?: Array<{ name: string; color: OptionColor }>;
  icon?: string;
  status_options?: Array<{
    id: string;
    name: string;
    color: OptionColor;
    group: "todo" | "progress" | "complete";
  }>;
  default_status?: string;
}

interface ViewRecord {
  id: string;
  name: string;
  kind: (typeof VIEW_KINDS)[number];
  filter?: { property_id: string; value: string };
  filters?: ViewFilterGroup;
  sorts?: Array<{ property_id: string; direction: "asc" | "desc" }>;
  group_by?: string;
  date_by?: string;
  minimal?: boolean;
  card_preview?: string;
  card_properties?: string[];
  widths?: Record<string, unknown>;
  wrap?: Record<string, unknown>;
  load_limit?: number;
  tools_minimized?: boolean;
}

interface DatabaseRecord {
  properties: PropertyRecord[];
  views: ViewRecord[];
  title_name?: string;
  title_icon?: string;
}

export interface PublishedFile {
  path: string;
  bucket?: string;
}

export interface PageRecord {
  id: string;
  title_content: StoredRun[];
  icon: string;
  kind: typeof pageKind.Type;
  parent_id?: string;
  properties?: Record<string, unknown>;
  property_files?: Record<string, unknown>;
  database?: DatabaseRecord;
  created_at: string;
  updated_at: string;
  created_by: string;
  updated_by: string;
  archived?: boolean;
  archived_at?: string;
  row_order?: number;
  database_id?: string;
  listed?: boolean;
  first_line?: string;
  preview?: string[];
  share_space_id?: string;
  cover?: (typeof COVER_IDS)[number];
  cover_image?: StoredFile;
  publication?: {
    id: string;
    url: string;
    owner: string;
    audience?: "anyone" | "signed_in";
    access?: "read" | "write";
    files: PublishedFile[];
    covers?: string[];
    names?: Array<{ id: string; name: string; icon?: string; database?: boolean }>;
  };
  full_width?: boolean;
  font?: (typeof FONTS)[number];
  layout?: "list" | "gallery";
}

export interface HistoryPart {
  page: string;
  version: string;
  generation: string;
  created_at: string;
  part: number;
  parts: number;
  payload: string;
}

type GraphScope = (typeof GRAPH_SCOPES)[number];

export interface SettingsRecord {
  theme?: (typeof THEMES)[number];
  text_size?: (typeof TEXT_SIZES)[number];
  font?: (typeof FONTS)[number];
  spellcheck?: boolean;
  sidebar_width?: number;
  sidebar_collapsed?: boolean;
  sidebar_expanded?: string[];
  peek_width?: number;
  code_language?: string;
  database_views?: Record<string, string>;
  favorites?: string[];
  sidebar_view?: (typeof SIDEBAR_VIEWS)[number];
  sidebar_sort?: (typeof SIDEBAR_SORTS)[number];
  graph?: {
    search: string;
    rows: boolean;
    orphans: boolean;
    depth: number;
    groups: Array<{ query: string; color: (typeof COLOR_NAMES)[number] }>;
    arrows: boolean;
    text_fade: number;
    node_size: number;
    link_thickness: number;
    center_force: number;
    repel_force: number;
    link_force: number;
    link_distance: number;
    open: { filters: boolean; groups: boolean; display: boolean; forces: boolean };
  };
  graph_scope?: { sidebar: GraphScope; page: GraphScope };
  roots?: string[];
}
