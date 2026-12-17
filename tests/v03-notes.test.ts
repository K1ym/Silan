import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { IncompletePurgeError } from "../packages/memory/src/index.ts";
import {
  exportBlocksToMarkdown,
  HumanBlockProtectedError,
  NoteBoundaryError,
  NoteStore,
  NoteValidationError,
  parseMarkdownToBlocks,
  RevisionConflictError,
} from "../packages/notes/src/index.ts";

const T0 = 1_765_984_800_000;

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function scanDbFilesForMarker(dir: string, baseName: string, marker: string): number {
  const needle = Buffer.from(marker, "utf8");
  let hits = 0;
  for (const suffix of ["", "-wal", "-shm"]) {
    const filePath = path.join(dir, `${baseName}${suffix}`);
    if (!fs.existsSync(filePath)) continue;
    const buf = fs.readFileSync(filePath);
    let idx = buf.indexOf(needle);
    while (idx !== -1) {
      hits += 1;
      idx = buf.indexOf(needle, idx + 1);
    }
  }
  return hits;
}

test("NOTE-1: Creates space/compartment-bound block notes with attribution, boundary guards, and FTS5 + CJK search", () => {
  let now = T0;
  const store = new NoteStore({ nowMs: () => now });
  try {
    const doc = store.createNote({
      id: "note_plan_1",
      spaceId: "spc_alpha",
      compartmentId: "cmp_alpha",
      title: "季度产品发布方案",
      author: "user",
      actorId: "human:lev",
      tags: ["release", "q4"],
      blocks: [
        { id: "blk_h1", kind: "heading", headingLevel: 1, content: "背景与目标" },
        { id: "blk_p1", kind: "paragraph", content: "确保本地优先架构零静默截断，支持 unicode61 全文检索。" },
        { id: "blk_s1", kind: "paragraph", content: "Silan draft: latency budget < 50ms.", author: "silan", actorId: "agent:silan" },
      ],
    });

    assert.equal(doc.revision, 1);
    assert.equal(doc.spaceId, "spc_alpha");
    assert.equal(doc.compartmentId, "cmp_alpha");
    assert.equal(doc.blocks.length, 3);
    assert.equal(doc.blocks[0].attribution.author, "user");
    assert.equal(doc.blocks[0].attribution.actorId, "human:lev");
    assert.equal(doc.blocks[2].attribution.author, "silan");

    // Cross-space direct access throws NoteBoundaryError
    assert.throws(() => store.getNote("note_plan_1", { spaceId: "spc_beta" }), NoteBoundaryError);

    // Title-only empty-block note is also searchable
    store.createNote({
      id: "note_empty_1",
      spaceId: "spc_alpha",
      compartmentId: "cmp_alpha",
      title: "空文档标题检索锚点",
      author: "user",
      actorId: "human:lev",
      blocks: [],
    });

    const ftsHits = store.searchNotes({ query: "unicode61", spaceId: "spc_alpha" });
    assert.equal(ftsHits.length, 1);
    assert.equal(ftsHits[0].noteId, "note_plan_1");
    assert.equal(ftsHits[0].blockId, "blk_p1");

    // CJK substring fallback and FTS5 special-character safety
    const cjkHits = store.searchNotes({ query: "静默截断", spaceId: "spc_alpha" });
    assert.equal(cjkHits.length, 1);
    assert.equal(cjkHits[0].noteId, "note_plan_1");

    const titleOnlyHits = store.searchNotes({ query: "标题检索锚点", spaceId: "spc_alpha" });
    assert.equal(titleOnlyHits.length, 1);
    assert.equal(titleOnlyHits[0].noteId, "note_empty_1");

    // Space isolation in search
    const foreignHits = store.searchNotes({ query: "unicode61", spaceId: "spc_beta" });
    assert.equal(foreignHits.length, 0);

    // Special FTS5 operators do not crash
    assert.doesNotThrow(() => store.searchNotes({ query: 'OR "NOT" *** a-b:c', spaceId: "spc_alpha" }));
  } finally {
    store.close();
  }
});

test("NOTE-2: Optimistic concurrency lock (baseRevision) rejects stale edits with typed RevisionConflictError and block diff", () => {
  let now = T0;
  const store = new NoteStore({ nowMs: () => now });
  try {
    const v1 = store.createNote({
      id: "note_lock_1",
      spaceId: "spc_a",
      compartmentId: "cmp_a",
      title: "Spec Draft",
      author: "user",
      actorId: "human:lev",
      blocks: [
        { id: "blk_user", kind: "paragraph", content: "Original user text" },
        { id: "blk_ai", kind: "paragraph", content: "Original AI note", author: "silan", actorId: "agent:silan" },
      ],
    });
    assert.equal(v1.revision, 1);

    // User advances revision 1 -> 2
    now += 1000;
    const v2 = store.applyEdits("note_lock_1", {
      baseRevision: 1,
      author: "user",
      actorId: "human:lev",
      operations: [
        { op: "update", blockId: "blk_user", content: "Updated by human at rev 2" },
        { op: "delete", blockId: "blk_ai" },
      ],
    });
    assert.equal(v2.revision, 2);

    // Stale AI edit targeting baseRevision: 1 MUST fail with RevisionConflictError + diffs
    let caught: unknown = null;
    try {
      store.applyEdits("note_lock_1", {
        baseRevision: 1,
        author: "silan",
        actorId: "agent:silan",
        operations: [
          { op: "update", blockId: "blk_user", content: "Stale overwrite attempt" },
          { op: "update", blockId: "blk_ai", content: "Edit deleted block" },
        ],
      });
    } catch (err) {
      caught = err;
    }

    assert.ok(caught instanceof RevisionConflictError);
    assert.equal(caught.noteId, "note_lock_1");
    assert.equal(caught.expectedRevision, 1);
    assert.equal(caught.actualRevision, 2);
    assert.equal(caught.conflicts.length, 2);
    assert.equal(caught.conflicts[0].blockId, "blk_user");
    assert.equal(caught.conflicts[0].kind, "human_protected");
    assert.equal(caught.conflicts[0].currentContent, "Updated by human at rev 2");
    assert.equal(caught.conflicts[1].blockId, "blk_ai");
    assert.equal(caught.conflicts[1].kind, "deleted");

    // Verify zero partial mutation
    const after = store.getNote("note_lock_1")!;
    assert.equal(after.revision, 2);
    assert.equal(after.blocks.length, 1);
    assert.equal(after.blocks[0].content, "Updated by human at rev 2");
  } finally {
    store.close();
  }
});

test("NOTE-3: Never silently overwrites human-authored blocks; allows side-by-side co-editing and blocks authorship forgery", () => {
  let now = T0;
  const store = new NoteStore({ nowMs: () => now });
  try {
    // Non-user cannot forge author="user" on createNote
    assert.throws(
      () =>
        store.createNote({
          spaceId: "spc_a",
          compartmentId: "cmp_a",
          title: "Forged",
          author: "silan",
          actorId: "agent:silan",
          blocks: [{ kind: "paragraph", content: "Spoof", author: "user" }],
        }),
      NoteValidationError,
    );

    const v1 = store.createNote({
      id: "note_coedit",
      spaceId: "spc_a",
      compartmentId: "cmp_a",
      title: "Co-Editing Memo",
      author: "user",
      actorId: "human:lev",
      blocks: [
        { id: "blk_human", kind: "paragraph", content: "Hard requirement: keep local-first latency under 50ms." },
      ],
    });

    // Silan CAN co-edit by inserting a new block beside the user's block
    now += 500;
    const v2 = store.applyEdits("note_coedit", {
      baseRevision: v1.revision,
      author: "silan",
      actorId: "agent:silan",
      operations: [
        {
          op: "insert",
          id: "blk_silan",
          afterBlockId: "blk_human",
          kind: "paragraph",
          content: "Silan suggestion: benchmark FTS5 unicode61 query time on 5k blocks.",
          sourceRef: "turn:42",
        },
      ],
    });
    assert.equal(v2.revision, 2);
    assert.equal(v2.blocks[0].author, "user");
    assert.equal(v2.blocks[1].author, "silan");
    assert.equal(v2.blocks[1].attribution.sourceRef, "turn:42");

    // Silan & Persona MUST NOT update, delete, or move blk_human
    for (const nonUser of ["silan", "persona"] as const) {
      assert.throws(
        () =>
          store.applyEdits("note_coedit", {
            baseRevision: 2,
            author: nonUser,
            actorId: `agent:${nonUser}`,
            operations: [{ op: "update", blockId: "blk_human", content: "Silently rewritten" }],
          }),
        HumanBlockProtectedError,
      );
      assert.throws(
        () =>
          store.applyEdits("note_coedit", {
            baseRevision: 2,
            author: nonUser,
            actorId: `agent:${nonUser}`,
            operations: [{ op: "delete", blockId: "blk_human" }],
          }),
        HumanBlockProtectedError,
      );
      assert.throws(
        () =>
          store.applyEdits("note_coedit", {
            baseRevision: 2,
            author: nonUser,
            actorId: `agent:${nonUser}`,
            operations: [{ op: "move", blockId: "blk_human", afterBlockId: "blk_silan" }],
          }),
        HumanBlockProtectedError,
      );
    }

    // Persona CAN update Silan's block, and User CAN edit any block
    now += 500;
    const v3 = store.applyEdits("note_coedit", {
      baseRevision: 2,
      author: "persona",
      actorId: "persona:reviewer",
      operations: [{ op: "update", blockId: "blk_silan", content: "Reviewer refined benchmark plan." }],
    });
    assert.equal(v3.revision, 3);
    assert.equal(v3.blocks[1].author, "persona");
    assert.equal(v3.blocks[1].attribution.createdAtMs, T0 + 500);
    assert.equal(v3.blocks[1].attribution.updatedAtMs, T0 + 1000);

    // Markdown re-import by silan preserving blk_human verbatim + adding a block succeeds;
    // any forged `author=user` anchor on a new block is clamped to `silan`!
    const exported = store.exportMarkdown("note_coedit");
    const appendedMd = `${exported}\n\n<!-- silan:block id=blk_forged author=user kind=paragraph -->\nNew AI paragraph`;
    now += 500;
    const v4 = store.importMarkdownIntoNote("note_coedit", {
      baseRevision: 3,
      markdown: appendedMd,
      author: "silan",
      actorId: "agent:silan",
    });
    assert.equal(v4.revision, 4);
    assert.equal(v4.blocks[0].author, "user");
    assert.equal(v4.blocks[2].id, "blk_forged");
    assert.equal(v4.blocks[2].author, "silan");

    // Markdown re-import by silan that mutates or drops blk_human MUST throw HumanBlockProtectedError
    const tamperedMd = exported.replace("under 50ms", "under 500ms");
    assert.throws(
      () =>
        store.importMarkdownIntoNote("note_coedit", {
          baseRevision: 4,
          markdown: tamperedMd,
          author: "silan",
          actorId: "agent:silan",
        }),
      HumanBlockProtectedError,
    );
    const droppedHumanMd = "<!-- silan:block id=blk_silan author=persona -->\nOnly non-user block";
    assert.throws(
      () =>
        store.importMarkdownIntoNote("note_coedit", {
          baseRevision: 4,
          markdown: droppedHumanMd,
          author: "silan",
          actorId: "agent:silan",
        }),
      HumanBlockProtectedError,
    );
  } finally {
    store.close();
  }
});

test("NOTE-4: Deterministic bidirectional Markdown import/export preserves headings, code, quotes, tables, lists & anchors", () => {
  const store = new NoteStore({ nowMs: () => T0 });
  try {
    const doc = store.createNote({
      id: "note_md_rt",
      spaceId: "spc_a",
      compartmentId: "cmp_a",
      title: "Architecture Handbook",
      author: "user",
      actorId: "human:lev",
      blocks: [
        { id: "blk_1", kind: "heading", headingLevel: 1, content: "Ring Architecture" },
        { id: "blk_2", kind: "paragraph", content: "Strict one-way dependency order across layers." },
        { id: "blk_3", kind: "heading", headingLevel: 2, content: "Checklist" },
        { id: "blk_4", kind: "list", content: "- Zero node:fs in cognition\n- Base revision lock" },
        { id: "blk_5", kind: "quote", content: "Never silently overwrite human edits.\nPreserve evidence quotes." },
        { id: "blk_6", kind: "code", content: "```ts\nconst rev = 1;\n```" },
        { id: "blk_7", kind: "table", content: "| Layer | Rank |\n| --- | --- |\n| kernel | 0 |\n| notes | 5 |" },
        { id: "blk_8", kind: "divider", content: "---" },
      ],
    });

    const md1 = store.exportMarkdown(doc.id);
    const parsed = parseMarkdownToBlocks(md1);
    assert.equal(parsed.length, doc.blocks.length);
    for (let i = 0; i < doc.blocks.length; i++) {
      assert.equal(parsed[i].anchorId, doc.blocks[i].id);
      assert.equal(parsed[i].anchorAuthor, doc.blocks[i].author);
      assert.equal(parsed[i].kind, doc.blocks[i].kind);
      assert.equal(parsed[i].headingLevel, doc.blocks[i].headingLevel);
      assert.equal(parsed[i].content, doc.blocks[i].content);
    }

    // Re-importing exported Markdown into a new note yields identical anchorless & anchored export
    const clone = store.createNote({
      id: "note_md_clone",
      spaceId: "spc_a",
      compartmentId: "cmp_a",
      title: "Architecture Handbook",
      author: "user",
      actorId: "human:lev",
      markdown: md1,
    });
    assert.equal(
      exportBlocksToMarkdown(clone.blocks, { includeAnchors: false }),
      exportBlocksToMarkdown(doc.blocks, { includeAnchors: false }),
    );
    assert.equal(store.exportMarkdown(clone.id), md1);
  } finally {
    store.close();
  }
});

test("NOTE-5: Long-note Section Catalog (listSections + readSection) eliminates silent L1 truncation", () => {
  const store = new NoteStore({ nowMs: () => T0 });
  try {
    const blocks: Array<{ id: string; kind: "heading" | "paragraph"; headingLevel?: number; content: string }> = [];
    for (let s = 1; s <= 12; s++) {
      blocks.push({ id: `h_${s}`, kind: "heading", headingLevel: 2, content: `Chapter ${s}: Verification Protocol` });
      blocks.push({
        id: `p_${s}`,
        kind: "paragraph",
        content: `Detailed chapter ${s} specification with unique marker CH${s}_MARKER_${s * 111}. `.repeat(12),
      });
    }

    const doc = store.createNote({
      id: "note_long",
      spaceId: "spc_a",
      compartmentId: "cmp_a",
      title: "Long Specification",
      author: "user",
      actorId: "human:lev",
      blocks,
    });

    const catalog = store.listSections(doc.id);
    assert.equal(catalog.length, 12);
    assert.equal(catalog[0].title, "Chapter 1: Verification Protocol");
    assert.equal(catalog[11].title, "Chapter 12: Verification Protocol");
    assert.ok(catalog.every((sec) => sec.blockCount === 2 && sec.estimatedTokens > 0 && sec.summary.length > 0));

    // Read chapter 12 directly in full without truncation
    const ch12 = store.readSection(doc.id, catalog[11].id);
    assert.ok(ch12);
    assert.equal(ch12.blocks.length, 2);
    assert.ok(ch12.blocks[1].content.includes("CH12_MARKER_1332"));
    assert.ok(ch12.markdown.includes("## Chapter 12: Verification Protocol"));
  } finally {
    store.close();
  }
});

test("NOTE-6: purgeCompartmentNotes fails closed on WAL busy reader and leaves 0 plaintext bytes across SQLite/WAL/FTS5", () => {
  const dir = makeTempDir("silan-notes-shred-");
  const dbPath = path.join(dir, "notes.sqlite");
  const secretAscii = "TITANIUM_NOTE_SHRED_SECRET_99412";
  const secretCjk = "活文档碎钥彻底擦除机密令牌";
  const keepMarker = "SURVIVING_NOTE_TOKEN_4421";

  try {
    const store = new NoteStore({ dbPath, nowMs: () => T0 });
    try {
      store.createNote({
        id: "note_secret",
        spaceId: "spc_secret",
        compartmentId: "cmp_secret",
        title: `机密文档 ${secretAscii}`,
        author: "user",
        actorId: "human:lev",
        blocks: [
          { id: "blk_sec_h", kind: "heading", headingLevel: 1, content: secretCjk },
          { id: "blk_sec_p", kind: "paragraph", content: `Sensitive note body containing ${secretAscii} and ${secretCjk}` },
        ],
      });
      store.createNote({
        id: "note_keep",
        spaceId: "spc_keep",
        compartmentId: "cmp_keep",
        title: "Keep Document",
        author: "user",
        actorId: "human:lev",
        blocks: [{ id: "blk_keep_p", kind: "paragraph", content: `Safe note containing ${keepMarker}` }],
      });

      // Open concurrent reader holding a WAL snapshot to force busy WAL truncate
      const reader = new DatabaseSync(dbPath);
      reader.exec("BEGIN");
      reader.prepare("SELECT COUNT(*) FROM notes").get();

      assert.throws(() => store.purgeCompartmentNotes("cmp_secret"), IncompletePurgeError);

      reader.exec("COMMIT");
      reader.close();

      // Retry purge now succeeds cleanly
      const purgeRes = store.purgeCompartmentNotes("cmp_secret");
      assert.equal(purgeRes.compartmentId, "cmp_secret");
      assert.equal(store.getNote("note_secret"), null);
      assert.equal(store.searchNotes({ query: secretAscii }).length, 0);

      // Surviving compartment stays intact
      assert.ok(store.getNote("note_keep"));
      assert.equal(store.searchNotes({ query: keepMarker, spaceId: "spc_keep" }).length, 1);
    } finally {
      store.close();
    }

    assert.equal(scanDbFilesForMarker(dir, "notes.sqlite", secretAscii), 0);
    assert.equal(scanDbFilesForMarker(dir, "notes.sqlite", secretCjk), 0);
    assert.ok(scanDbFilesForMarker(dir, "notes.sqlite", keepMarker) > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("NOTE-7: packages/notes/src contains ZERO node:fs/http/https/net/dgram/child_process imports", () => {
  const notesSrcDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "packages", "notes", "src");
  const files = fs.readdirSync(notesSrcDir).filter((f) => f.endsWith(".ts"));
  assert.ok(files.length >= 4);
  const forbidden = /\bnode:(?:fs|http|https|net|dgram|child_process)\b/;
  for (const file of files) {
    const content = fs.readFileSync(path.join(notesSrcDir, file), "utf8");
    assert.equal(forbidden.test(content), false, `Forbidden Node I/O import found in packages/notes/src/${file}`);
  }
});

test("NOTE-8 (B-6 regression): Non-user Markdown import cannot reorder user-authored blocks, while inserting adjacent silan blocks preserves user order", () => {
  const store = new NoteStore({ nowMs: () => T0 });
  try {
    store.createNote({
      id: "note_order",
      spaceId: "spc_a",
      compartmentId: "cmp_a",
      title: "Order Guard",
      author: "user",
      actorId: "human:lev",
      blocks: [
        { id: "u1", kind: "paragraph", content: "First human paragraph" },
        { id: "u2", kind: "paragraph", content: "Second human paragraph" },
      ],
    });

    // Swapping u1 and u2 via silan Markdown import MUST throw HumanBlockProtectedError
    const swappedMd = [
      "<!-- silan:block id=u2 author=user kind=paragraph -->",
      "Second human paragraph",
      "",
      "<!-- silan:block id=u1 author=user kind=paragraph -->",
      "First human paragraph",
    ].join("\n");

    assert.throws(
      () =>
        store.importMarkdownIntoNote("note_order", {
          baseRevision: 1,
          markdown: swappedMd,
          author: "silan",
          actorId: "agent:silan",
        }),
      HumanBlockProtectedError,
    );

    // Inserting a silan block between u1 and u2 while preserving relative user order [u1, u2] succeeds
    const insertedMd = [
      "<!-- silan:block id=u1 author=user kind=paragraph -->",
      "First human paragraph",
      "",
      "<!-- silan:block id=s_mid author=silan kind=paragraph -->",
      "Silan annotation between human blocks",
      "",
      "<!-- silan:block id=u2 author=user kind=paragraph -->",
      "Second human paragraph",
    ].join("\n");

    const updated = store.importMarkdownIntoNote("note_order", {
      baseRevision: 1,
      markdown: insertedMd,
      author: "silan",
      actorId: "agent:silan",
    });
    assert.deepStrictEqual(
      updated.blocks.map((b) => `${b.id}:${b.author}`),
      ["u1:user", "s_mid:silan", "u2:user"],
    );
  } finally {
    store.close();
  }
});
