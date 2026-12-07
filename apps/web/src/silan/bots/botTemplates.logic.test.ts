import { describe, expect, it } from "vite-plus/test";

import {
  FALLBACK_SILAN_BOT_TEMPLATES,
  filterBotTemplatesByCategory,
  findBotTemplateById,
  groupRunnerOptionsByProvider,
  matchBotTemplatesByQuery,
  pickNextUnusedSpaceId,
  pickPreferredRunnerForTemplate,
  resolveAvailableSpacesForRow,
} from "./botTemplates.logic";

describe("botTemplates.logic", () => {
  it("exposes 10 unique curated templates matching server template ids", () => {
    expect(FALLBACK_SILAN_BOT_TEMPLATES).toHaveLength(10);
    const ids = new Set(FALLBACK_SILAN_BOT_TEMPLATES.map((t) => t.id));
    expect(ids.size).toBe(10);
    expect(ids.has("frontend-polisher" as never)).toBe(true);
    expect(ids.has("translation-reviewer" as never)).toBe(true);
    expect(ids.has("schedule-secretary" as never)).toBe(true);
  });

  it("filters templates by category and finds by id", () => {
    expect(filterBotTemplatesByCategory("all")).toHaveLength(10);
    const engCount = filterBotTemplatesByCategory("engineeringAndProduct").length;
    const designCount = filterBotTemplatesByCategory("contentAndDesign").length;
    const collabCount = filterBotTemplatesByCategory("dailyCollaboration").length;
    expect(engCount).toBeGreaterThan(0);
    expect(designCount).toBeGreaterThan(0);
    expect(collabCount).toBeGreaterThan(0);
    expect(engCount + designCount + collabCount).toBe(10);
    expect(findBotTemplateById("aesthetic-designer")?.name.zh).toBe("审美设计师");
    expect(findBotTemplateById("unknown-id")).toBeNull();
  });

  it("matches templates in command palette by Chinese/English names and keywords", () => {
    expect(matchBotTemplatesByQuery("").map((t) => t.id)).toEqual([
      "aesthetic-designer",
      "code-reviewer",
      "writing-assistant",
    ]);
    expect(matchBotTemplatesByQuery("审美").map((t) => t.id)).toContain("aesthetic-designer");
    expect(matchBotTemplatesByQuery("reviewer").map((t) => t.id)).toContain("code-reviewer");
    expect(matchBotTemplatesByQuery("翻译").map((t) => t.id)).toContain("translation-reviewer");
    expect(matchBotTemplatesByQuery("新建 Bot").map((t) => t.id)).toEqual([
      "aesthetic-designer",
      "code-reviewer",
      "writing-assistant",
    ]);
  });

  it("picks preferred runner driver for template with fallback", () => {
    const designer = findBotTemplateById("aesthetic-designer")!;
    const picked = pickPreferredRunnerForTemplate(designer, [
      { instanceId: "codex", model: "gpt-5.4", entry: { driverKind: "codex" } },
      { instanceId: "claude", model: "claude-sonnet-4", entry: { driverKind: "claudeAgent" } },
    ]);
    expect(picked?.instanceId).toBe("claude");

    const writer = findBotTemplateById("writing-assistant")!;
    const writerPicked = pickPreferredRunnerForTemplate(writer, [
      { kind: "silanModel" as const, instanceId: "__silanModel__", model: "default", entry: null },
      {
        kind: "codingCli" as const,
        instanceId: "claude",
        model: "claude-sonnet-4",
        entry: { driverKind: "claudeAgent" },
      },
    ]);
    expect(writerPicked?.kind).toBe("silanModel");

    const reviewer = findBotTemplateById("code-reviewer")!;
    const reviewerPicked = pickPreferredRunnerForTemplate(reviewer, [
      { kind: "silanModel" as const, instanceId: "__silanModel__", model: "default", entry: null },
      {
        kind: "codingCli" as const,
        instanceId: "codex",
        model: "gpt-5.4",
        entry: { driverKind: "codex" },
      },
    ]);
    expect(reviewerPicked?.instanceId).toBe("codex");
  });

  it("groups runner options by provider instance while preserving order", () => {
    const groups = groupRunnerOptionsByProvider([
      { instanceId: "codex", providerLabel: "Codex", model: "gpt-5.4" },
      { instanceId: "claude", providerLabel: "Claude Code", model: "claude-sonnet-4" },
      { instanceId: "codex", providerLabel: "Codex", model: "gpt-5.3" },
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toEqual({
      instanceId: "codex",
      providerLabel: "Codex",
      options: [
        { instanceId: "codex", providerLabel: "Codex", model: "gpt-5.4" },
        { instanceId: "codex", providerLabel: "Codex", model: "gpt-5.3" },
      ],
    });
    expect(groups[1]?.instanceId).toBe("claude");
  });

  it("prevents duplicate space selection across rows", () => {
    const spaces = [
      { id: "space-a", title: "Alpha" },
      { id: "space-b", title: "Beta" },
    ];
    const rows = [
      { rowKey: "r1", spaceId: "space-a" },
      { rowKey: "r2", spaceId: "space-b" },
    ];
    expect(resolveAvailableSpacesForRow(spaces, rows, "r1").map((s) => s.id)).toEqual(["space-a"]);
    expect(pickNextUnusedSpaceId(spaces, ["space-a"])).toBe("space-b");
    expect(pickNextUnusedSpaceId(spaces, ["space-a", "space-b"])).toBeNull();
  });
});
