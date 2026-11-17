/* What Notes is built on, declared once. Its collections: its records
   (src/platform/records.ts), kept in the member's own scope and, for the
   page trees shared there, in a space's (`scopes`), each with its shape
   (`fields`), which every host checks on every write and from which the
   app's types are read (src/core/types.ts). A field is limited only where
   it says so. A paragraph's words and a page's name are rich text
   (`t.richText()`): they merge character by character when two people type
   in them at once; every other field is written by a patch of the fields
   that changed. `terminus push` sends them with the release and the
   platform holds each collection to its definition, so a definition never
   changes in place. The services it uses, each at the version it is built
   against: the web's pictures, and the card brick that reads a YouTube
   video or a post on X (src/features/editor/embed-details.ts). The channel
   its people send its maintainers feature requests on, through Collect. Its
   typefaces are Terminus's system fonts, which
   every page has (src/platform/fonts.ts). And what agents may use: the
   records they may read (a collection's `agents` word), and the operations
   agents call: on Notes' server, with no window open, or in the person's
   Notes window.

   What it declares — the kinds, the colours, the covers, history's limits —
   the app reads from here. It imports nothing of Notes'.

   The browser (src/main.tsx) imports this file first; a `Plane`
   (src/platform/plane.ts) opens a collection through the handle it answers,
   by name, and a space's records through its `.in(spaceId)`. History is
   bounded by the host's retention. */

import { schema, t } from "@terminus-ai/sdk";

/** What a paragraph is: a line of words, a heading, a list item, a code
 *  block, a file — or a group, the lines under it gathered into one block of
 *  the page, by its name and icon. A picture, or a link to a page, is never
 *  a paragraph of its own: it stands among a line's words, and a line that
 *  holds nothing else is it on a line of its own. A page lives in its
 *  parent, as a file in a folder (`parent_id`); its words only link to
 *  pages. */
export const BLOCK_KINDS = ["text", "heading1", "heading2", "heading3", "todo", "bullet", "numbered", "quote", "callout", "divider", "code", "file", "table", "group"] as const;

/** Notion's nine colours, in the order Notion lists them. A block or a run of
 *  text takes one as its text colour, or — with `_background` — as a
 *  highlight behind it. */
export const COLOR_NAMES = ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"] as const;
export const CONTENT_COLORS = [...COLOR_NAMES, ...COLOR_NAMES.map((name) => `${name}_background` as const)];

/** The gradients a page's cover may be (features/editor/page-decoration.ts). */
export const COVER_IDS = ["slate", "dawn", "moss", "tide", "orchid", "clay", "ink", "paper"] as const;

/** What a database's property holds, and the layouts of its views. */
export const PROPERTY_TYPES = ["text", "select", "multi_select", "status", "date", "person", "image"] as const;
export const VIEW_KINDS = ["table", "board", "list", "gallery", "calendar"] as const;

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
export const SIDEBAR_SORTS = ["manual", "name", "name-desc", "modified", "modified-asc", "created", "created-asc"] as const;

/** What a graph shows: the pages around the open one, or all of them. */
export const GRAPH_SCOPES = ["local", "all"] as const;

/** How much history a page keeps: the host retires what is past them. */
export const HISTORY_LIMIT = 20;
export const HISTORY_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const HISTORY_BUDGET_BYTES = 10 * 1024 * 1024;

/** The host retires a complete checkpoint (all parts) as one entry. */
const HISTORY_RETENTION = {
  groupBy: "page", entryBy: "version", timestamp: "created_at",
  maxAgeSeconds: HISTORY_AGE_MS / 1000, maxEntries: HISTORY_LIMIT, maxBytes: HISTORY_BUDGET_BYTES,
};

/* ── What the commands take ───────────────────────────────────────────────
   `t` fields, each saying what it is to the agent choosing it, and left out
   unless it is required. Field names are the agents': snake_case, as
   Notes' ids. */

const pageId = t.id().optional().describe("The page: its id (find_pages, list_pages, whats_open). Left out, the page open in the window.");
/** A page an operation on the server works on: there is no window to have
 *  one open. */
const namedPageId = t.id().describe("The page: its id (find_pages, list_pages).");
const databaseId = t.id().optional().describe("The database page: its id. Left out, the page open in the window.");
const paragraphs = t.list(t.id(), 100).describe("The paragraphs.");
const COLORS = ["", ...CONTENT_COLORS];
/** What an agent may make a paragraph: every kind but a table, and a group,
 *  which groupBlocks makes. */
const PARAGRAPH_KINDS = BLOCK_KINDS.filter((kind) => kind !== "table" && kind !== "group");
const options = t.list(t.name(), 100).optional().describe("A Select's or a Multi-select's options.");

/** A run of words with its marks, or a mention. */
const run = t.object({
  text: t.string(32000).describe("The words; a mention's is the one invisible character U+2063."),
  marks: t.object({
    bold: t.bool().optional(), italic: t.bool().optional(), underline: t.bool().optional(), strike: t.bool().optional(), code: t.bool().optional(),
    link: t.string(2048).optional().describe("An http(s) address, or #<page id>."),
    color: t.choice(...COLORS).optional(),
  }).optional(),
  mention: t.object({
    kind: t.choice("page", "date"),
    page_id: t.id().optional(),
    date: t.date().optional(),
  }).optional(),
});

/** What a paragraph is, as createBlock and updateBlock take it. */
const paragraph = {
  kind: t.choice(...PARAGRAPH_KINDS).optional().describe("Its kind; text unless said."),
  text: t.string(32000).optional().describe("Its words, plain (or content, not both)."),
  content: t.list(run, 500).optional().describe("Its words as runs with marks, links and mentions (or text, not both)."),
  checked: t.bool().optional().describe("A to-do's tick."),
  language: t.string(64).optional().describe("A code paragraph's language."),
  color: t.choice(...COLORS).optional().describe("Its colour, or a _background highlight; empty for none."),
  icon: t.string(64).optional().describe("A callout's emoji."),
  target_page_id: t.id().optional().describe("A page to link to: the link goes at the end of its words."),
  source_file_block_id: t.id().optional().describe("A paragraph holding a picture, or a file paragraph, whose bytes it shows: a file paragraph's become this one's; a picture's go at the end of its words."),
  embed_url: t.string(2048).optional().describe("A YouTube video or a post on X: its card goes at the end of the paragraph's words."),
  width: t.number(1, 10000).optional().describe("The width of the card embed_url places, in pixels; its own when left out."),
};

/** What the operations on pages and paragraphs take, named: Notes' own
 *  code reads their types (src/model/operations.ts). */
export const FIND_PAGES_INPUT = { query: t.string(200).optional().describe("The words to find.") };
export const EXPORT_MARKDOWN_INPUT = { page_id: namedPageId, version_id: t.id().optional().describe("A checkpoint of the page's, from list_versions.") };
export const CREATE_PAGE_INPUT = {
  title: t.string(500).optional().describe("Its name."),
  icon: t.string(64).optional().describe("An emoji."),
  text: t.string(32000).optional().describe("Its first paragraph."),
  parent_id: t.id().optional().describe("The page or database it goes in; left out, the top level."),
  kind: t.choice("document", "database").default("document").describe("A page of words, or a database."),
  view: t.choice(...VIEW_KINDS).optional().describe("A database's first view."),
  expanded: t.bool().optional().describe("Its link in its parent page shows it in place, as a block."),
};
export const CREATE_BLOCK_INPUT = {
  page_id: namedPageId,
  ...paragraph,
  before_id: t.id().optional().describe("The paragraph it goes before."),
  after_id: t.id().optional().describe("The paragraph it goes after."),
  parent_block_id: t.id().optional().describe("The paragraph or block it goes inside, last."),
};
export const IMPORT_MARKDOWN_INPUT = { page_id: namedPageId, markdown: t.string(100000).describe("The Markdown.") };

/* ── What each record holds ────────────────────────────────────────────
   Its fields, at every depth, as the code writes them. What a record
   schema cannot say is a JSON object here (`t.json`), read through Notes'
   own checks: the maps a database and a table keep. */

const object = () => t.json({ type: "object" });

/** Bytes a picture or a file paragraph shows, stored beside the pages: in
 *  the member's own storage for a private page, in the space's bucket for a
 *  shared one (`space`), which every member reads; `owner` wrote them. A
 *  picture's own size draws its box before its bytes arrive; `preview` is a
 *  smaller copy beside a large original. */
const storedFile = t.object({
  path: t.string(), owner: t.string(), space: t.string().optional(), name: t.string(), size: t.number(), type: t.string(),
  width: t.number().optional(), height: t.number().optional(), preview: t.string().optional(),
});

/** A paragraph's own fields, but its words. */
const paragraphFields = {
  id: t.string(),
  kind: t.choice(...BLOCK_KINDS),
  /** The paragraph it is under; none at the top of its page. */
  parent_id: t.string().optional(),
  order: t.number(),
  checked: t.bool().optional(),
  language: t.string().optional(),
  color: t.choice(...CONTENT_COLORS).optional(),
  /** A callout's emoji, in place of the default 💡. */
  icon: t.string().optional(),
  /** A file paragraph's bytes; its caption is its words. */
  file: storedFile.optional(),
  /** A group's name; unnamed, it goes by its first line. */
  name: t.string().optional(),
  /** A group folded to its name, for everyone. */
  folded: t.bool().optional(),
  /** A group drawn as a grid of cards, one a paragraph, in place of its
   *  lines; unset, its lines. */
  layout: t.choice("list", "gallery").optional(),
  table: t.object({
    columns: t.list(t.object({ id: t.string(), width: t.number().optional() })),
    rows: object().describe("Its rows by id: each { order, cells }, its cells' words by column id."),
    header_row: t.bool().optional(),
    header_column: t.bool().optional(),
  }).optional(),
};

/** A database's properties, as the pages it holds keep their values. */
const property = t.object({
  id: t.string(),
  name: t.string(),
  type: t.choice(...PROPERTY_TYPES),
  /** A Select's or a Multi-select's options, in the order they are
   *  offered: each its name, which a row holds, and its pill's colour —
   *  Notion's grey or one of its nine. */
  options: t.list(t.object({ name: t.string(), color: t.choice("default", ...COLOR_NAMES) })).optional(),
  /** The mark drawn beside the column's name, a key of `PROPERTY_ICONS`;
   *  unset, or unknown to a build, the type's. */
  icon: t.string().optional(),
  /** A status's options, each in its group — not begun, under way,
   *  finished — its pill Notion's grey or one of its nine. Unset, Notion's
   *  three; kept through a change of type, so a Status turned into Text and
   *  back still has its own. */
  status_options: t.list(t.object({
    id: t.string(), name: t.string(), color: t.choice("default", ...COLOR_NAMES), group: t.choice("todo", "progress", "complete"),
  })).optional(),
  /** The option a row reads as until one is chosen; unset, the first To-do. */
  default_status: t.string().optional(),
});

const sort = t.object({ property_id: t.string(), direction: t.choice("asc", "desc") });

/** A saved way of looking at a database. Views belong to the database, so
 *  they are shared with everyone who can see it, as in Notion; which view a
 *  person has open is theirs alone (`database_views`). A column is a
 *  property's id, or the row-name column's (`TITLE_COLUMN`). */
const view = t.object({
  id: t.string(),
  name: t.string(),
  kind: t.choice(...VIEW_KINDS),
  filter: t.object({ property_id: t.string(), value: t.string() }).optional(),
  /** The rows' order, as Notion's sorts: by the first key, rows alike on it
   *  by the next, and so on. */
  sorts: t.list(sort).optional(),
  /** Board: the status or select property whose options are the columns. */
  group_by: t.string().optional(),
  /** Calendar: the date property that places each row on a day. */
  date_by: t.string().optional(),
  /** Table: drawn as a plain Markdown table. */
  minimal: t.bool().optional(),
  /** Gallery: what a card shows above its name — an Image property's first
   *  picture (its id), the page's cover ("cover"), its first lines
   *  ("content") or nothing ("none"); unset, the first Image property, else
   *  the first lines. And the properties a card shows; unset, every one. */
  card_preview: t.string().optional(),
  card_properties: t.list(t.string()).optional(),
  /** Table: each column's width in CSS pixels, set by dragging its edge,
   *  and the columns whose words keep to one line (false), by its "Wrap
   *  text"; every other column wraps. */
  widths: object().optional().describe("Each column's width, by property id."),
  wrap: object().optional().describe("The columns whose words keep to one line (false), by property id."),
  /** Table: how many rows show before "Load more", as Notion's load limit:
   *  10, 25, 50 or 100; unset, 25. */
  load_limit: t.number().optional(),
  /** Its tools folded away to its settings, as Notion's Minimize does. */
  tools_minimized: t.bool().optional(),
});

/** How the graph draws the workspace — Obsidian's graph settings: what it
 *  shows (filters: the pages a query finds, database rows or not, pages
 *  joined to nothing or not, how far around a page), what it colours
 *  (groups), how it draws (arrows, when names show, how big the dots and
 *  how thick the lines are) and how it lays out (forces), and which of the
 *  panel's sections are open. */
const graph = t.object({
  search: t.string(), rows: t.bool(), orphans: t.bool(), depth: t.number(),
  groups: t.list(t.object({ query: t.string(), color: t.choice(...COLOR_NAMES) })),
  arrows: t.bool(), text_fade: t.number(), node_size: t.number(), link_thickness: t.number(),
  center_force: t.number(), repel_force: t.number(), link_force: t.number(), link_distance: t.number(),
  open: t.object({ filters: t.bool(), groups: t.bool(), display: t.bool(), forces: t.bool() }),
});

export default schema({
  collections: {
    // A member's own pages, and the page trees shared into a space: the
    // same collections in either scope. Agents read pages and paragraphs as
    // records: a page's record (its id the page's) holds its name, icon,
    // parent and database; a paragraph's, its page, kind and words.
    pages: {
      scopes: ["personal", "space"],
      fields: {
        id: t.string(),
        title_content: t.richText().describe("Its name: the only place it is kept."),
        icon: t.string(),
        kind: t.choice("document", "database"),
        /** The page it is in; none at the top level. */
        parent_id: t.string().optional(),
        /** A database row's values, words — a Multi-select's a list of its
         *  options' names — and its pictures apart from them, so a column can
         *  change type and back with neither kind of value standing in the
         *  other's place. */
        properties: object().optional().describe("A database row's values, by property id: words, or a Multi-select's list of option names."),
        property_files: object().optional().describe("A database row's pictures, by the id of the Image property holding them."),
        database: t.object({
          properties: t.list(property),
          views: t.list(view),
          /** The column holding each row's name — Notion's title property —
           *  and its mark; unset, "Name" and Notion's "Aa". */
          title_name: t.string().optional(),
          title_icon: t.string().optional(),
        }).optional(),
        created_at: t.string(),
        updated_at: t.string(),
        created_by: t.string(),
        updated_by: t.string(),
        archived: t.bool().optional(),
        /** When it went to the trash. */
        archived_at: t.string().optional(),
        /** Where it stands among the pages beside it — its database's
         *  rows, or, in the page list's own order, the pages under its
         *  parent — as a moment in milliseconds; unset, the moment it was
         *  made. */
        row_order: t.number().optional(),
        /** A database's row: its database, which is its parent. A window
         *  reads a database's rows only while the database is open, so a
         *  row says whose it is where a query can find it. */
        database_id: t.string().optional(),
        /** A row with anything in it — words in its body, a page under it,
         *  an icon or a cover — which the page list shows under its
         *  database; unset, its values alone. */
        listed: t.bool().optional(),
        /** What other pages show of a page whose paragraphs a window does not
         *  read (spec/notes-scale, decision 8), kept as its body changes:
         *  its first line, its name while it has none of its own; its first
         *  lines, a card's preview. */
        first_line: t.string().optional(),
        preview: t.list(t.string(), 4).optional(),
        /** The space it was shared into, on the page shared there. */
        share_space_id: t.string().optional(),
        /** A gradient, or a picture from the member's computer, which wins
         *  over it: whatever sets one clears the other. */
        cover: t.choice(...COVER_IDS).optional(),
        cover_image: storedFile.optional(),
        /** Its publication (spec/notes-publish): its link, the member who made
         *  it — the one who changes it or takes it down — and, as Terminus
         *  was last told them, the files it shows and the databases and rows
         *  it carries with the page (`covers`); with the name and icon of
         *  each page it links to or holds and does not carry (`names`). */
        publication: t.object({
          id: t.string(),
          url: t.string(),
          owner: t.string(),
          audience: t.choice("anyone", "signed_in").optional(),
          access: t.choice("read", "write").optional(),
          files: t.list(t.object({ path: t.string(), bucket: t.string().optional() })),
          covers: t.list(t.string()).optional(),
          names: t.list(t.object({
            id: t.string(),
            name: t.string(),
            icon: t.string().optional(),
            database: t.bool().optional(),
          })).optional(),
        }).optional(),
        /** Notion's "Full width" and font, which travel with the page. */
        full_width: t.bool().optional(),
        font: t.choice(...FONTS).optional(),
        /** A page drawn as a gallery — its paragraphs a grid of cards — as a
         *  gallery turned into a page stays one; unset, its lines. */
        layout: t.choice("list", "gallery").optional(),
      },
      indexes: ["database_id"],
      // Quick Find finds a page by its name, and by its paragraphs' words.
      search: { fields: ["title_content"] },
      agents: "read",
    },
    blocks: {
      scopes: ["personal", "space"],
      fields: {
        page: t.string().describe("The page it is a paragraph of."),
        ...paragraphFields,
        content: t.richText(),
        /** The pages its words link to, each once: a page's backlinks are
         *  the paragraphs whose list holds it. */
        links: t.list(t.string()).optional(),
        /** A row's paragraph: the row's database, so what acts on a whole
         *  database reads every row's paragraphs at once. */
        database_id: t.string().optional(),
      },
      // A window reads the paragraphs of the pages it shows, the ones that
      // link to a page, and a database's rows' at once.
      indexes: ["page", "links", "database_id"],
      search: { fields: ["content", "name"] },
      agents: "read",
    },
    // A part of a page's checkpoint (src/platform/history-record.ts).
    versions: {
      scopes: ["personal", "space"],
      fields: {
        page: t.string(), version: t.string(), generation: t.string(), created_at: t.string(),
        part: t.int(), parts: t.int(), payload: t.string(),
      },
      // A page's history is read while the page is shown.
      indexes: ["page"],
      retention: HISTORY_RETENTION,
    },
    // The member's own settings, which nobody else sees: `preferences` and
    // `roots` (the top level's order).
    workspace_settings: {
      fields: {
        theme: t.choice(...THEMES).optional(),
        /** Settings: how big a page's words are, the face of every page that
         *  holds "default", and whether misspelled words are marked. */
        text_size: t.choice(...TEXT_SIZES).optional(),
        font: t.choice(...FONTS).optional(),
        spellcheck: t.bool().optional(),
        sidebar_width: t.number().optional(),
        sidebar_collapsed: t.bool().optional(),
        /** The pages open in the page list's tree, as Obsidian keeps them. */
        sidebar_expanded: t.list(t.string()).optional(),
        /** How wide the docked side peek was dragged; unset, half the pane. */
        peek_width: t.number().optional(),
        /** The language a new code block starts in: the last one set, as in
         *  Notion; unset, plain text. */
        code_language: t.string().optional(),
        database_views: object().optional().describe("The view each database was last open on, by database id."),
        /** Starred pages, in the order they were starred: this member's alone. */
        favorites: t.list(t.string()).optional(),
        sidebar_view: t.choice(...SIDEBAR_VIEWS).optional(),
        sidebar_sort: t.choice(...SIDEBAR_SORTS).optional(),
        graph: graph.optional(),
        /** What each graph shows: the page list's, and the one open as a page. */
        graph_scope: t.object({ sidebar: t.choice(...GRAPH_SCOPES), page: t.choice(...GRAPH_SCOPES) }).optional(),
        roots: t.list(t.string()).optional(),
      },
      agents: "read",
    },
    // The list items the member has folded to their own line, as Obsidian
    // folds them, which nobody else sees: one record a line, by its
    // paragraph's id, so two devices folding at once never write over each
    // other (src/features/editor/folds.ts).
    folds: {
      fields: {
        page: t.string().describe("The page the folded line is a paragraph of."),
      },
    },
  },
  services: {
    /** A post's pictures and a video's still, as bytes (embed-details.ts). */
    web: "@terminus/web-access@0.0.1",
    /** What a card says: a video's title and channel, a post's author,
     *  words and pictures (embed-details.ts). */
    cards: "@terminus/web-card-preview@0.0.1",
  },
  /** What people send Notes' maintainers, read in Notes' inbox: a feature
   *  request, `{ text }` (features/sidebar/AccountWindow.tsx). */
  channels: {
    feature_requests: {},
  },
  /* What Notes does for people, which agents call. The ones they need most
     run on Notes' server (src/server), with no window open, on the person's
     own pages or a space's (`space`); the rest run in the person's Notes
     window on the Terminus desktop (src/app/commands.ts), on every page the
     window holds. Both change pages as the window's own controls do
     (src/model/operations.ts). */
  operations: {
    findPages: {
      runs: "server",
      effect: "read",
      from: ["agents"],
      description: "Find pages by name as ⌘K (Quick Find) does: names that start with the words, then names that contain them — at most 12. Without words, the 8 pages changed last. Never the trash. The person's own pages, or a shared space's (space). Each has its id (the page_id of the other commands; open it with open {page: \"/?page=<id>\"}), name, kind and place (the pages above it).",
      input: FIND_PAGES_INPUT,
    },
    exportMarkdown: {
      runs: "server",
      effect: "read",
      from: ["agents"],
      description: "Read a page as Markdown, as Notes copies it: its paragraphs in order with the blocks shown in it — headings, lists, to-dos, quotes, code, tables, dividers, links and page mentions; pictures and files by name. version_id reads a checkpoint from its history (list_versions) instead. A database's rows are list_rows'.",
      input: EXPORT_MARKDOWN_INPUT,
    },
    getBacklinks: {
      runs: "window",
      effect: "read",
      description: "The pages that link to a page, as its Backlinks count them: links from outside the page it lives in only.",
      input: { page_id: pageId },
    },
    listRows: {
      runs: "window",
      effect: "read",
      description: "A database's rows in a view's order: its filter, then its sorts (first key first); rows alike keep the order they were added in. view_id is the database's first view unless said; search keeps rows whose name contains the words. Each row is a page — its id, name, and values by property id (property ids and views are in the database page's record, get_page). Paged: pass next_cursor back as after.",
      input: {
        page_id: databaseId,
        view_id: t.id().optional().describe("One of its views."),
        search: t.string(200).optional().describe("Words a row's name contains."),
        after: t.id().optional().describe("next_cursor of the page before."),
        limit: t.int(1, 100).default(50).describe("At most this many rows."),
      },
    },
    listVersions: {
      runs: "window",
      effect: "read",
      description: "A page's history: the checkpoints kept of it (at most 20, none older than 30 days), oldest first — each with its id, summary, author and time. Read one with export_markdown {version_id}; bring one back with restore_version.",
      input: { page_id: pageId },
    },
    createPage: {
      runs: "server",
      effect: "write",
      from: ["agents"],
      description: "Make a page, as New page does: at the top level, inside a page (it lives there, as a file in a folder, and a link to it goes at the end of that page's words; expanded shows it there in place), or inside a database (a row of it). In a shared space (space), inside one of its pages. kind database makes a database whose first view is view (table unless said). title, icon (an emoji) and text (its first paragraph) are optional; add more with import_markdown. Answers the new page.",
      input: CREATE_PAGE_INPUT,
    },
    updatePage: {
      runs: "window",
      effect: "write",
      description: "Rename or decorate a page: its title (a rename keeps the links on the words it leaves), icon (an emoji; empty for none), cover (one of Notes' gradients; empty for none — it replaces a cover picture), full_width, font, and layout (gallery draws its paragraphs as a grid of cards). A database row's values are set with set_row_property.",
      input: {
        page_id: pageId,
        title: t.string(500).optional().describe("Its new name."),
        icon: t.string(64).optional().describe("An emoji, or empty for none."),
        cover: t.choice("", ...COVER_IDS).optional().describe("A gradient, or empty for none."),
        full_width: t.bool().optional().describe("Words across the whole window."),
        font: t.choice(...FONTS).optional().describe("Its typeface; default is each reader's own."),
        layout: t.choice("list", "gallery").optional().describe("gallery draws a document's paragraphs as a grid of cards, list as lines."),
      },
    },
    movePage: {
      runs: "window",
      effect: "write",
      description: "Move a page — its row, and everything in it — as Move to does: under another page (parent_id), or to the top level (top_level). Never into itself or a page inside it, into a database or into the trash; a shared page stays where it is shared, and a page leaves a shared tree only for someone with Full access.",
      input: {
        page_id: pageId,
        parent_id: t.id().optional().describe("The page it goes in."),
        top_level: t.bool().optional().describe("To the top level."),
      },
    },
    duplicatePage: {
      runs: "window",
      effect: "write",
      description: "Copy a page with everything in it, as Duplicate does: named \"<name> (copy)\", its row right after the original's, every page and paragraph under a fresh id; a database row keeps its values. Answers the copy.",
      input: { page_id: pageId },
    },
    archivePage: {
      runs: "window",
      effect: "write",
      description: "Move a page and everything in it to the trash, as Move to trash does: links to it stay, reading as in the trash, and restore_page brings it back.",
      input: { page_id: pageId },
    },
    restorePage: {
      runs: "window",
      effect: "write",
      description: "Bring a page back from the trash, as Restore does: into the page it lived in, or the top level when that is gone. A page in the trash with a page above it comes back with that one.",
      input: { page_id: t.id().describe("The page in the trash.") },
    },
    deletePage: {
      runs: "window",
      effect: "write",
      description: "Delete a page in the trash for good — everything in it and its history — as Delete permanently does. It cannot be undone, so a page not in the trash is refused: archive_page first.",
      input: { page_id: t.id().describe("The page in the trash.") },
    },
    setFavorite: {
      runs: "window",
      effect: "write",
      description: "Star or unstar a page in the person's own Favorites. Nothing on the page changes — it may be shared — and nobody else sees it.",
      input: { page_id: pageId, favorite: t.bool().describe("true to star, false to unstar.") },
    },
    createBlock: {
      runs: "server",
      effect: "write",
      from: ["agents"],
      description: "Add a paragraph to a page: its kind (text unless said; headings, todo, bullet, numbered, quote, callout, divider, code, file) with text or content (runs with marks, http(s) or #page links, page and date mentions), checked, language, color, icon. target_page_id links a page at the end of its words — alone, the line stands for the page; file shows the bytes of a file paragraph in this page, and any other kind takes a picture in this page at the end of its words (source_file_block_id); embed_url puts a YouTube or X card at the end of its words, width wide. At the end unless before_id, after_id or parent_block_id (inside it) says. The page as it was goes into its history first, so History takes the change back.",
      input: CREATE_BLOCK_INPUT,
    },
    updateBlock: {
      runs: "window",
      effect: "write",
      description: "Change a paragraph — its words (text or content), kind, checked, language, color, icon, link target, file or card — as the editor does. A line holding nothing but a link to a page, or a sub-page shown in place (its id is its page's): expanded true shows the page in place, false folds it into its link; locked keeps it read only there. A group: layout draws it as a gallery or as lines. Its page's name and icon are update_page's.",
      input: {
        page_id: pageId,
        block_id: t.id().describe("The paragraph, or the sub-page shown in place."),
        ...paragraph,
        expanded: t.bool().optional().describe("A sub-page's: shown in place (true) or folded into its row (false)."),
        locked: t.bool().optional().describe("A sub-page shown in place: read only there."),
        layout: t.choice("list", "gallery").optional().describe("A group's: gallery draws its paragraphs as a grid of cards, list as lines."),
      },
    },
    deleteBlocks: {
      runs: "window",
      effect: "write",
      description: "Delete paragraphs and everything under them, as Delete does. A block or a sub-page's row among them sends its page to the trash, whole (restore_page brings it back).",
      input: { page_id: pageId, block_ids: paragraphs },
    },
    duplicateBlocks: {
      runs: "window",
      effect: "write",
      description: "Copy paragraphs, with what is under them, right after the last of them — under fresh ids, as Duplicate does. A group is copied with its paragraphs; a sub-page shown in place is copied as the page it is; a sub-page's row brings a copy of its page.",
      input: { page_id: pageId, block_ids: paragraphs },
    },
    moveBlocks: {
      runs: "window",
      effect: "write",
      description: "Move paragraphs, with what is under them, above, below or inside another paragraph or block of the page, as dragging them does. Nothing moves into itself.",
      input: {
        page_id: pageId,
        block_ids: paragraphs,
        target_id: t.id().describe("The paragraph they go by."),
        position: t.choice("above", "below", "inside").describe("Where, by the target."),
      },
    },
    groupBlocks: {
      runs: "window",
      effect: "write",
      description: "Group paragraphs, as Group does: the run of them is gathered into a group of the page, where they were; never a page of its own. Given a group, or exactly its paragraphs, it is that group. name names it. Answers the group's id.",
      input: {
        page_id: pageId,
        block_ids: paragraphs,
        name: t.string(120).optional().describe("The group's name; empty, it goes by its first line."),
        layout: t.choice("list", "gallery").optional().describe("gallery draws its paragraphs as a grid of cards — a picture, a file, a link each — in place of its lines."),
      },
    },
    turnGroupIntoPage: {
      runs: "window",
      effect: "write",
      description: "Make a group a sub-page of the page it is in, as Turn into page does: its name, icon and layout (a gallery stays one) become the page's, its paragraphs the page's own, and the page is shown in place where the group stood. Answers the new page's id.",
      input: { page_id: pageId, block_id: t.id().describe("The group.") },
    },
    ungroupBlock: {
      runs: "window",
      effect: "write",
      description: "Take a group apart, as Ungroup does: its paragraphs stay where they are, in the page around it, and the group goes. A sub-page shown in place comes apart the same way, and its page goes.",
      input: { page_id: pageId, block_id: t.id().describe("The group, or the sub-page shown in place (its page's id).") },
    },
    importMarkdown: {
      runs: "server",
      effect: "write",
      from: ["agents"],
      description: "Add Markdown at the end of a page, as pasting it does: headings, lists, to-dos, quotes, code fences, tables, dividers, bold, italic, inline code, strikethrough and links. The page as it was goes into its history first, so History takes the change back.",
      input: IMPORT_MARKDOWN_INPUT,
    },
    createProperty: {
      runs: "window",
      effect: "write",
      description: "Add a property — a column — to a database, as Add property does: type text, select, multi_select, status, date, person or image; a name; a Select's or Multi-select's options; index places it (0 first). copy_of copies a property instead, its values with it, as Duplicate does.",
      input: {
        page_id: databaseId,
        type: t.choice(...PROPERTY_TYPES).optional().describe("What it holds."),
        name: t.string(200).optional().describe("Its name."),
        options,
        index: t.int(0).optional().describe("Where it goes among the properties; last unless said."),
        copy_of: t.id().optional().describe("A property to copy."),
      },
    },
    updateProperty: {
      runs: "window",
      effect: "write",
      description: "Rename a database property, change its type (values are kept where the new type can hold them, as Change type does), or set a Select's or Multi-select's options. The row-name column (property_id name) is only renamed.",
      input: {
        page_id: databaseId,
        property_id: t.id().describe("The property, or name for the row-name column."),
        name: t.string(200).optional().describe("Its new name."),
        type: t.choice(...PROPERTY_TYPES).optional().describe("Its new type."),
        options,
      },
    },
    deleteProperty: {
      runs: "window",
      effect: "write",
      description: "Remove a property from a database, as Delete does: views stop filtering, sorting, grouping or dating by it, and the rows keep their values.",
      input: { page_id: databaseId, property_id: t.id().describe("The property.") },
    },
    setRowProperty: {
      runs: "window",
      effect: "write",
      description: "Set a database row's value: value for text, select (one of its options), status (one of its options), date (YYYY-MM-DD) or person, empty to clear; values (some of its options, none to clear) for a Multi-select; images (picture paragraph ids, their bytes reused) for an Image property. property_id name renames the row.",
      input: {
        page_id: t.id().describe("The row: a page of the database."),
        property_id: t.id().describe("The property, or name for the row's name."),
        value: t.string(2000).optional().describe("Its value; empty clears it."),
        values: t.list(t.name(), 100).optional().describe("A Multi-select's options, in order; none clears it."),
        images: t.list(t.id(), 50).optional().describe("An Image property's pictures: picture paragraphs' ids."),
      },
    },
    createView: {
      runs: "window",
      effect: "write",
      description: "Add a saved view to a database — table, board, list, gallery or calendar (a board or calendar adds the Status or Date property it needs when there is none) — or copy_of a view, filters and all. Answers its id.",
      input: {
        page_id: databaseId,
        kind: t.choice(...VIEW_KINDS).optional().describe("Its layout."),
        name: t.string(200).optional().describe("Its name."),
        copy_of: t.id().optional().describe("A view to copy."),
      },
    },
    updateView: {
      runs: "window",
      effect: "write",
      description: "Change a database view: name; layout (kind); filter (a Select, Multi-select or Status property and a value — a Multi-select keeps the rows holding it; empty clears); sorts (property ids, name for the row name, first key first, each once) or sort_property_id with sort_direction; group_by (Status or Select); date_by (a Date, for a calendar); minimal (a table drawn as Markdown); a gallery's card_preview (none, cover, content or an Image property) and card_properties. An empty id clears a setting.",
      input: {
        page_id: databaseId,
        view_id: t.id().describe("The view."),
        name: t.string(200).optional().describe("Its name."),
        kind: t.choice(...VIEW_KINDS).optional().describe("Its layout."),
        filter_property_id: t.string(128).optional().describe("The property it filters by; empty for none."),
        filter_value: t.string(200).optional().describe("The value kept."),
        sort_property_id: t.string(128).optional().describe("One property to sort by; empty for none."),
        sort_direction: t.choice("asc", "desc").default("asc").describe("sort_property_id's direction."),
        sorts: t.list(t.object({ property_id: t.id(), direction: t.choice("asc", "desc").default("asc") }), 20).optional().describe("The sort keys, first key first."),
        group_by: t.string(128).optional().describe("A Status or Select property; empty for none."),
        date_by: t.string(128).optional().describe("A Date property; empty for none."),
        minimal: t.bool().optional().describe("A table drawn as Markdown."),
        card_preview: t.string(128).optional().describe("none, cover, content or an Image property."),
        card_properties: t.list(t.id(), 50).optional().describe("The properties its cards show."),
      },
    },
    deleteView: {
      runs: "window",
      effect: "write",
      description: "Delete a saved view of a database; its last view stays.",
      input: { page_id: databaseId, view_id: t.id().describe("The view.") },
    },
    checkpointPage: {
      runs: "window",
      effect: "write",
      description: "Keep a checkpoint of a page in its history before a larger change, so restore_version can bring it back. Checkpoints close in time coalesce, and an unchanged page adds none. Answers the newest checkpoint's id.",
      input: { page_id: pageId, summary: t.string(200).optional().describe("What it is before.") },
    },
    restoreVersion: {
      runs: "window",
      effect: "write",
      description: "Bring a page back to a checkpoint from its history, as Restore in page history does: what it said then comes back, while where it lives and the space it is shared into stay as they are; what it held until now stays in its history.",
      input: { page_id: pageId, version_id: t.id().describe("The checkpoint, from list_versions.") },
    },
    setPreferences: {
      runs: "window",
      effect: "write",
      description: "Change the person's own Notes settings, which nobody else sees: theme, text size, the face of every page that hasn't chosen one, spellcheck, the page list's view and sort, whether the page list is folded, and the view a database opens on (database_id with view_id).",
      input: {
        theme: t.choice(...THEMES).optional().describe("Its colours."),
        text_size: t.choice(...TEXT_SIZES).optional().describe("How big a page's words are."),
        font: t.choice(...FONTS).optional().describe("The face of every page that hasn't chosen one."),
        spellcheck: t.bool().optional().describe("Misspelled words marked."),
        sidebar_view: t.choice(...SIDEBAR_VIEWS).optional().describe("What the page list shows."),
        sidebar_sort: t.choice(...SIDEBAR_SORTS).optional().describe("The page list's order."),
        sidebar_collapsed: t.bool().optional().describe("The page list folded away."),
        database_id: t.id().optional().describe("A database."),
        view_id: t.id().optional().describe("Its view to open on."),
      },
    },
  },
});
