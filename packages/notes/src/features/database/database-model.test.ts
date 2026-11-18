import { expect, it } from "vite-plus/test";
import type { DatabaseConfig, NotePage } from "../../core/types.ts";
import { changePropertyType, propertyValue, TITLE_COLUMN, viewRows } from "./database-model.ts";

function row(id: string, title: string, tags: string[], status?: string): NotePage {
  return {
    id,
    title,
    icon: "",
    kind: "document",
    parent_id: "database",
    block_tree: { by_id: {} },
    created_at: "2026-11-17T00:00:00Z",
    updated_at: "2026-11-17T00:00:00Z",
    created_by: "alice",
    updated_by: "alice",
    properties: { tags, ...(status ? { status } : {}) },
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
