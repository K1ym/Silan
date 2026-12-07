import { describe, expect, it } from "@effect/vitest";

import { buildDatabaseConfig, resolveDatabaseRowProperties } from "./noteDatabaseSchema.ts";
import { sanitizeNoteSvg } from "./noteSvgSanitizer.ts";

describe("sanitizeNoteSvg", () => {
  it("preserves clean vector diagrams, styles, local gradient/use refs, injects xmlns, and extracts dimensions", () => {
    const raw = `
      <!-- 60-minute workout pacing bar -->
      <svg viewBox="0 0 640 160">
        <defs>
          <linearGradient id="warmGrad" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stop-color="#f6d365"/>
            <stop offset="100%" stop-color="#fda085"/>
          </linearGradient>
          <filter id="softShadow">
            <feDropShadow dx="0" dy="2" stdDeviation="3" flood-color="#000" flood-opacity="0.12"/>
          </filter>
          <g id="dot"><circle cx="0" cy="0" r="4" fill="#334155"/></g>
        </defs>
        <style>.label { font-family: sans-serif; font-size: 14px; fill: #1e293b; }</style>
        <rect x="16" y="32" width="200" height="44" rx="8" fill="url(#warmGrad)" filter="url(#softShadow)"/>
        <use href="#dot" x="40" y="54"/>
        <text x="56" y="59" class="label">热身 10min &amp; 激活</text>
      </svg>
    `;
    const result = sanitizeNoteSvg(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.width).toBe(640);
    expect(result.height).toBe(160);
    expect(result.svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(result.svg).toContain('fill="url(#warmGrad)"');
    expect(result.svg).toContain('filter="url(#softShadow)"');
    expect(result.svg).toContain('href="#dot"');
    expect(result.svg).toContain("热身 10min &amp; 激活");
    expect(result.svg).not.toContain("<!--");
  });

  it("extracts explicit width/height and computes missing axis from viewBox", () => {
    const explicit = sanitizeNoteSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" width="800px" height="320"><rect width="800" height="320"/></svg>',
    );
    expect(explicit.ok).toBe(true);
    if (explicit.ok) {
      expect(explicit.width).toBe(800);
      expect(explicit.height).toBe(320);
    }

    const ratio = sanitizeNoteSvg(
      '<svg width="400" viewBox="0 0 800 200"><line x1="0" y1="0" x2="800" y2="200"/></svg>',
    );
    expect(ratio.ok).toBe(true);
    if (ratio.ok) {
      expect(ratio.width).toBe(400);
      expect(ratio.height).toBe(100);
    }
  });

  it("rejects scripts, foreignObject, iframe/object/embed/image, event handlers, dangerous protocols, external hrefs, CSS @import, and oversize payloads", () => {
    const payloads: ReadonlyArray<readonly [string, string]> = [
      ["script tag", '<svg viewBox="0 0 10 10"><script>alert(1)</script></svg>'],
      [
        "foreignObject tag",
        '<svg viewBox="0 0 10 10"><foreignObject width="10" height="10"><div>hi</div></foreignObject></svg>',
      ],
      ["iframe tag", '<svg viewBox="0 0 10 10"><iframe src="https://evil.example"/></svg>'],
      ["object tag", '<svg viewBox="0 0 10 10"><object data="https://evil.example"/></svg>'],
      ["embed tag", '<svg viewBox="0 0 10 10"><embed src="https://evil.example"/></svg>'],
      [
        "image external ref",
        '<svg viewBox="0 0 10 10"><image href="https://evil.example/pixel.png"/></svg>',
      ],
      [
        "onload handler",
        '<svg viewBox="0 0 10 10" onload="alert(1)"><rect width="5" height="5"/></svg>',
      ],
      [
        "onclick handler",
        '<svg viewBox="0 0 10 10"><rect width="5" height="5" ONCLICK="alert(1)"/></svg>',
      ],
      ["javascript href", '<svg viewBox="0 0 10 10"><use href="javascript:alert(1)"/></svg>'],
      [
        "entity-encoded javascript in style",
        '<svg viewBox="0 0 10 10"><rect style="background:&#x6a;avascript:alert(1)"/></svg>',
      ],
      [
        "external http href",
        '<svg viewBox="0 0 10 10"><use xlink:href="https://evil.example/sprite.svg#a"/></svg>',
      ],
      [
        "data url in fill",
        '<svg viewBox="0 0 10 10"><rect fill="url(data:image/png;base64,AAAA)"/></svg>',
      ],
      [
        "external url in style",
        '<svg viewBox="0 0 10 10"><style>rect { fill: url(https://evil.example/bg.png); }</style><rect/></svg>',
      ],
      [
        "css @import",
        '<svg viewBox="0 0 10 10"><style>@import url("https://evil.example/a.css");</style><rect/></svg>',
      ],
      [
        "doctype entity",
        '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg><text>&xxe;</text></svg>',
      ],
      ["oversize > 128KB", `<svg viewBox="0 0 10 10"><text>${"a".repeat(132_000)}</text></svg>`],
    ];
    for (const [label, svg] of payloads) {
      const res = sanitizeNoteSvg(svg);
      expect(res.ok, `expected "${label}" to be rejected`).toBe(false);
    }
  });
});

describe("database schema & row property mapping", () => {
  it("builds multi-view database configs and maps row properties by name or ID and option IDs/names", () => {
    const config = buildDatabaseConfig({
      titleName: "训练项目",
      properties: [
        {
          id: "status",
          name: "状态",
          type: "status",
          options: [
            { id: "todo", name: "待开始", color: "gray", group: "todo" },
            { id: "doing", name: "进行中", color: "blue", group: "progress" },
            { id: "done", name: "已完成", color: "green", group: "complete" },
          ],
          defaultStatus: "todo",
        },
        {
          name: "部位",
          type: "select",
          options: [
            { name: "推力", color: "orange" },
            { name: "拉力", color: "purple" },
          ],
        },
        {
          name: "标签",
          type: "multi_select",
          options: [
            { name: "核心", color: "yellow" },
            { name: "力量", color: "red" },
          ],
        },
        { name: "时长", type: "number" },
        { name: "打卡", type: "checkbox" },
        { name: "日期", type: "date" },
      ],
      views: [
        { name: "看板", kind: "board", groupBy: "状态" },
        { name: "表格", kind: "table" },
        { name: "画廊", kind: "gallery", cardPreview: "cover", cardProperties: ["部位", "时长"] },
        { name: "日历", kind: "calendar" },
      ],
    });
    expect(config).not.toBeNull();
    if (!config) return;
    expect(config.views[0]?.group_by).toBe("status");
    expect(config.views[2]?.card_preview).toBe("cover");
    expect(config.views[2]?.card_properties).toHaveLength(2);
    expect(config.views[3]?.date_by).toBe("prop_6");

    const resolved = resolveDatabaseRowProperties(config, {
      状态: "doing",
      部位: "推力",
      标签: ["核心", "力量"],
      时长: 60,
      打卡: true,
      日期: "2026-12-08",
    });
    expect(resolved).toEqual({
      status: "进行中",
      prop_2: "推力",
      prop_3: ["核心", "力量"],
      prop_4: "60",
      prop_5: "true",
      prop_6: "2026-12-08",
    });

    expect(resolveDatabaseRowProperties(config, { 状态: "不存在的状态" })).toBeNull();
    expect(resolveDatabaseRowProperties(config, { 未知列: "x" })).toBeNull();
    expect(resolveDatabaseRowProperties(config, { 日期: "2026-02-30" })).toBeNull();
  });
});
