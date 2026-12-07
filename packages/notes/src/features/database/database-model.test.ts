import { expect, it } from "vite-plus/test";
import type { DatabaseConfig, NotePage, WorkspaceState } from "../../core/types.ts";
import { emptyWorkspace } from "../../core/workspace-state.ts";
import { WorkspaceDocument } from "../../platform/workspace-document.ts";
import {
  changePropertyType,
  formatNumberValue,
  isCheckboxChecked,
  parseNumberValue,
  propertyValue,
  TITLE_COLUMN,
  viewFilters,
  viewRows,
  withFilters,
} from "./database-model.ts";

function row(
  id: string,
  title: string,
  tags: string[],
  status?: string,
  extraProperties: Record<string, string | string[]> = {},
): NotePage {
  return {
    id,
    title,
    icon: "",
    kind: "document",
    parent_id: "database",
    block_tree: { by_id: {} },
    created_at: "2026-11-17T00:00:00Z",
    updated_at: "2026-11-17T00:00:00Z",
    created_by: "silan",
    updated_by: "silan",
    properties: { tags, ...(status ? { status } : {}), ...extraProperties },
  };
}

it("filters Multi-select membership, sorts by status rank and then sorts titles numerically", () => {
  const config: DatabaseConfig = {
    properties: [
      { id: "tags", name: "标签", type: "multi_select" },
      { id: "status", name: "状态", type: "status" },
    ],
    views: [
      {
        id: "table",
        name: "表格",
        kind: "table",
        filter: { property_id: "tags", value: "保留" },
        sorts: [
          { property_id: "status", direction: "asc" },
          { property_id: TITLE_COLUMN, direction: "asc" },
        ],
      },
    ],
  };
  const rows = [
    row("done", "任务 1", ["保留"], "Done"),
    row("ten", "任务 10", ["保留"]),
    row("two", "任务 2", ["其他", "保留"]),
    row("hidden", "任务 0", ["其他"]),
    row("other", "项目", ["保留"]),
  ];
  expect(
    viewRows(rows, config.views[0]!, config.properties, "任务").map((page) => page.id),
  ).toEqual(["two", "ten", "done"]);

  const changed = changePropertyType(config, "tags", "text", rows);
  expect(changed.views[0]?.filter).toBeUndefined();
  expect(propertyValue(rows[2]!, changed.properties[0]!)).toBe("其他, 保留");
  expect(rows[2]?.properties?.tags).toEqual(["其他", "保留"]);
  expect(config.views[0]?.filter).toEqual({ property_id: "tags", value: "保留" });
});

it("supports number, checkbox, and relation properties with sorting and multi-condition AND/OR filters", () => {
  const targetA: NotePage = { ...row("target_a", "Alpha Spec", []), parent_id: null };
  const targetB: NotePage = { ...row("target_b", "Beta Spec", []), parent_id: null };

  const config: DatabaseConfig = {
    properties: [
      { id: "score", name: "Score", type: "number" },
      { id: "done", name: "Done", type: "checkbox" },
      { id: "links", name: "Related", type: "relation" },
    ],
    views: [{ id: "table", name: "Table", kind: "table" }],
  };

  const rows = [
    row("r1", "First", [], undefined, { score: "100", done: "true", links: ["target_b"] }),
    row("r2", "Second", [], undefined, { score: "2", done: "", links: ["target_a"] }),
    row("r3", "Third", [], undefined, {
      score: "-5.5",
      done: "true",
      links: ["target_a", "target_b"],
    }),
    row("r4", "Fourth", [], undefined, { score: "", done: "", links: [] }),
  ];
  const pages: Record<string, NotePage> = {
    target_a: targetA,
    target_b: targetB,
    ...Object.fromEntries(rows.map((item) => [item.id, item])),
  };

  expect(parseNumberValue(" -5.5 ")).toBe(-5.5);
  expect(parseNumberValue("nope")).toBeNull();
  expect(formatNumberValue("100")).toBe("100");
  expect(isCheckboxChecked("true")).toBe(true);
  expect(isCheckboxChecked("")).toBe(false);

  // Numeric sort ascending puts -5.5 < 2 < 100 and sinks empty.
  const byNumberAsc = viewRows(
    rows,
    { ...config.views[0]!, sorts: [{ property_id: "score", direction: "asc" }] },
    config.properties,
    "",
    pages,
  );
  expect(byNumberAsc.map((item) => item.id)).toEqual(["r3", "r2", "r1", "r4"]);

  // Checkbox sort descending puts checked first, ascending puts unchecked first.
  const byDoneDesc = viewRows(
    rows,
    { ...config.views[0]!, sorts: [{ property_id: "done", direction: "desc" }] },
    config.properties,
    "",
    pages,
  );
  expect(byDoneDesc.slice(0, 2).map((item) => item.id)).toEqual(["r1", "r3"]);

  // Relation sort ascending compares resolved target page titles ("Alpha Spec" < "Beta Spec").
  const byRelAsc = viewRows(
    rows,
    { ...config.views[0]!, sorts: [{ property_id: "links", direction: "asc" }] },
    config.properties,
    "",
    pages,
  );
  expect(byRelAsc.map((item) => item.id)).toEqual(["r2", "r3", "r1", "r4"]);

  // Multi-condition AND filter: score >= 0 AND done == true -> only r1.
  const andView = withFilters(config.views[0]!, {
    combinator: "and",
    rules: [
      { id: "f1", property_id: "score", operator: "gte", value: "0" },
      { id: "f2", property_id: "done", operator: "eq", value: "true" },
    ],
  });
  expect(viewRows(rows, andView, config.properties, "", pages).map((item) => item.id)).toEqual([
    "r1",
  ]);

  // Multi-condition OR filter: score < 0 OR links is_empty -> r3 and r4.
  const orView = withFilters(config.views[0]!, {
    combinator: "or",
    rules: [
      { id: "f1", property_id: "score", operator: "lt", value: "0" },
      { id: "f2", property_id: "links", operator: "is_empty" },
    ],
  });
  expect(viewRows(rows, orView, config.properties, "", pages).map((item) => item.id)).toEqual([
    "r3",
    "r4",
  ]);

  // Relation contains + legacy view.filter backward compatibility.
  const relContains = withFilters(config.views[0]!, {
    combinator: "and",
    rules: [{ id: "f1", property_id: "links", operator: "contains", value: "target_a" }],
  });
  expect(viewRows(rows, relContains, config.properties, "", pages).map((item) => item.id)).toEqual([
    "r2",
    "r3",
  ]);
  expect(
    viewFilters({ filter: { property_id: "score", value: "2" } }, config.properties).rules,
  ).toEqual([{ id: "legacy", property_id: "score", operator: "eq", value: "2" }]);
});

it("hydrates unread database rows lazily through WorkspaceDocument.openRows", async () => {
  const unreadRow: NotePage = { ...row("row_unread", "Unread", []), body_unread: true };
  const loadedRow: NotePage = row("row_loaded", "Loaded", []);
  const otherPage: NotePage = { ...row("other", "Other", []), parent_id: null, body_unread: true };
  const state: WorkspaceState = {
    ...emptyWorkspace(),
    pages: {
      row_unread: unreadRow,
      row_loaded: loadedRow,
      other: otherPage,
    },
  };
  const requested: string[] = [];
  const doc = new WorkspaceDocument({
    getState: () => state,
    subscribe: () => () => {},
    blockStamp: () => null,
    readPage: async (id) => {
      requested.push(id);
    },
  });

  const reading = doc.openRows("database");
  await reading.ready;
  reading.release();

  expect(requested).toEqual(["row_unread"]);
});
