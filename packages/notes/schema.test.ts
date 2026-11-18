import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
import { NOTES_OPERATION_INPUTS } from "./schema.ts";

it("decodes inputs for all five operations, defaulting the page kind", () => {
  const { findPages, exportMarkdown, createPage, createBlock, importMarkdown } =
    NOTES_OPERATION_INPUTS;
  expect(Schema.decodeUnknownSync(findPages)({ query: "笔记" })).toEqual({ query: "笔记" });
  expect(
    Schema.decodeUnknownSync(exportMarkdown)({ page_id: "page_1", version_id: "version_1" }),
  ).toEqual({ page_id: "page_1", version_id: "version_1" });
  expect(Schema.decodeUnknownSync(createPage)({ title: "笔记" })).toEqual({
    title: "笔记",
    kind: "document",
  });
  const rootBlockId = `block_${"p".repeat(80)}_root`;
  const rich = {
    page_id: "page_1",
    after_id: rootBlockId,
    content: [
      {
        text: "\u2063",
        mention: { kind: "page", page_id: "page_2", block_id: rootBlockId },
      },
      { text: "plain", marks: { link: "" } },
      { text: "\u2063", mention: { kind: "date", date: "2026-11-18" } },
    ],
  };
  expect(Schema.decodeUnknownSync(createBlock)(rich)).toEqual(rich);
  expect(
    Schema.decodeUnknownSync(importMarkdown)({ page_id: "page_1", markdown: "# 中文" }),
  ).toEqual({ page_id: "page_1", markdown: "# 中文" });
});

it("rejects invalid IDs, lengths, choices, dates and conflicting block inputs", () => {
  const { findPages, exportMarkdown, createPage, createBlock, importMarkdown } =
    NOTES_OPERATION_INPUTS;
  expect(() => Schema.decodeUnknownSync(findPages)({ query: "字".repeat(201) })).toThrow();
  expect(() => Schema.decodeUnknownSync(exportMarkdown)({ page_id: "../page_1" })).toThrow();
  expect(() => Schema.decodeUnknownSync(createPage)({ view: "board" })).toThrow();
  expect(() =>
    Schema.decodeUnknownSync(createPage)({ kind: "database", view: "unknown" }),
  ).toThrow();
  const decodeBlock = Schema.decodeUnknownSync(createBlock);
  for (const invalid of [
    { kind: "group" },
    { text: "words", content: [] },
    { before_id: "one", after_id: "two" },
    { embed_url: "https://example.com", width: Infinity },
    { content: [{ text: "\u2063", mention: { kind: "page" } }] },
    { content: [{ text: "\u2063", mention: { kind: "date", date: "2026-02-30" } }] },
    { content: [{ text: "link", marks: { link: "javascript:bad()" } }] },
  ]) {
    expect(() => decodeBlock({ page_id: "page_1", ...invalid })).toThrow();
  }
  expect(() =>
    Schema.decodeUnknownSync(importMarkdown)({ page_id: "page_1", markdown: "字".repeat(100001) }),
  ).toThrow();
});
