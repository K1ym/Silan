import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  Commitment,
  Deliberation,
  LivingSynthesis,
  MemoryEntry,
  Space,
  TensionCard,
} from "../../../contracts/src/index.ts";
import { LIVING_SYNTHESIS_SECTIONS } from "../../../contracts/src/index.ts";
import type { OpenExportSummary } from "../../../contracts/src/v03-sovereignty.ts";
import { OpenExportSummarySchema } from "../../../contracts/src/v03-sovereignty.ts";
import type { OutputRedactor } from "../../../secrets/src/index.ts";
import type { ExportableNote, ExportOpenArchiveOptions } from "./types.ts";

const SECTION_HEADINGS: Readonly<Record<(typeof LIVING_SYNTHESIS_SECTIONS)[number], string>> = {
  goalAndJudgment: "1. Goal & Current Judgment",
  verifiedFacts: "2. Verified Facts",
  openTensions: "3. Open Tensions",
  rejectedOptions: "4. Rejected Options & Rationale",
  blockersAndNextStep: "5. Blockers & Next Step",
  knownGaps: "6. Known Gaps",
};

function sanitizeSlug(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+|[._]+$/g, "");
  return (cleaned || "item").slice(0, 80);
}

function yamlScalar(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  // Always JSON-quote strings for 100% safe YAML 1.2 compatibility (prevents frontmatter `---` injection)
  return JSON.stringify(value);
}

function renderFrontmatter(fields: Readonly<Record<string, unknown>>): string {
  const lines = ["---"];
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) {
      if (v.length === 0) {
        lines.push(`${k}: []`);
      } else {
        lines.push(`${k}:`);
        for (const item of v) {
          lines.push(`  - ${yamlScalar(item as string | number | boolean | null)}`);
        }
      }
    } else {
      lines.push(`${k}: ${yamlScalar(v as string | number | boolean | null)}`);
    }
  }
  lines.push("---", "");
  return lines.join("\n");
}

function hasTable(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(tableName) as { name: string } | undefined;
  return Boolean(row);
}

function readDaemonTables(dataDir: string): {
  spaces: Space[];
  deliberations: Deliberation[];
  commitments: Commitment[];
} {
  const dbPath = path.join(dataDir, "daemon.sqlite");
  if (!fs.existsSync(dbPath)) {
    return { spaces: [], deliberations: [], commitments: [] };
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const spaces: Space[] = hasTable(db, "spaces")
      ? (db.prepare(`SELECT * FROM spaces ORDER BY created_at_ms ASC`).all() as Array<Record<string, unknown>>).map((r) => ({
          id: String(r.id),
          name: String(r.name),
          description: r.description != null ? String(r.description) : undefined,
          status: String(r.status) as Space["status"],
          compartmentId: String(r.compartment_id),
          mountedFolders: JSON.parse(String(r.mounted_folders_json ?? "[]")) as string[],
          isCodeSpace: Number(r.is_code_space) === 1,
          tags: JSON.parse(String(r.tags_json ?? "[]")) as string[],
          lifecycleState: (r.lifecycle_state === "archived" ? "archived" : "active") as Space["lifecycleState"],
          archivedAtMs: r.archived_at_ms != null ? Number(r.archived_at_ms) : null,
          createdAtMs: Number(r.created_at_ms),
          updatedAtMs: Number(r.updated_at_ms),
        }))
      : [];

    const deliberations: Deliberation[] = hasTable(db, "deliberations")
      ? (db.prepare(`SELECT * FROM deliberations ORDER BY created_at_ms ASC`).all() as Array<Record<string, unknown>>).map(
          (r) => ({
            id: String(r.id),
            spaceId: String(r.space_id),
            mandateId: r.mandate_id != null ? String(r.mandate_id) : undefined,
            question: String(r.question),
            chosenOption: String(r.chosen_option),
            rationale: String(r.rationale),
            rejectedOptions: JSON.parse(String(r.rejected_options_json ?? "[]")),
            assumptions: JSON.parse(String(r.assumptions_json ?? "[]")),
            flipConditions: JSON.parse(String(r.flip_conditions_json ?? "[]")),
            evidenceQuotes: JSON.parse(String(r.evidence_quotes_json ?? "[]")),
            status: String(r.status) as Deliberation["status"],
            authorityEpoch: Number(r.authority_epoch),
            createdAtMs: Number(r.created_at_ms),
            updatedAtMs: Number(r.updated_at_ms),
          }),
        )
      : [];

    const commitments: Commitment[] = hasTable(db, "commitments")
      ? (db.prepare(`SELECT * FROM commitments ORDER BY created_at_ms ASC`).all() as Array<Record<string, unknown>>).map(
          (r) => ({
            id: String(r.id),
            spaceId: String(r.space_id),
            direction: String(r.direction) as Commitment["direction"],
            posture: String(r.posture) as Commitment["posture"],
            status: String(r.status) as Commitment["status"],
            title: String(r.title),
            counterparty: r.counterparty != null ? String(r.counterparty) : undefined,
            description: r.description != null ? String(r.description) : undefined,
            dueAtMs: r.due_at_ms != null ? Number(r.due_at_ms) : undefined,
            sourceRef: r.source_ref != null ? String(r.source_ref) : undefined,
            createdAtMs: Number(r.created_at_ms),
            updatedAtMs: Number(r.updated_at_ms),
          }),
        )
      : [];

    return { spaces, deliberations, commitments };
  } finally {
    db.close();
  }
}

function readCognitionTables(dataDir: string): {
  memories: MemoryEntry[];
  syntheses: LivingSynthesis[];
  tensions: TensionCard[];
} {
  const dbPath = path.join(dataDir, "cognition.sqlite");
  if (!fs.existsSync(dbPath)) {
    return { memories: [], syntheses: [], tensions: [] };
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const memories: MemoryEntry[] = hasTable(db, "memory_entries")
      ? (
          db
            .prepare(`SELECT * FROM memory_entries WHERE is_head = 1 ORDER BY recorded_at ASC`)
            .all() as Array<Record<string, unknown>>
        ).map((r) => ({
          id: String(r.id),
          compartmentId: String(r.compartment_id),
          scope: String(r.scope) as MemoryEntry["scope"],
          spaceId: r.space_id != null ? String(r.space_id) : null,
          conversationId: r.conversation_id != null ? String(r.conversation_id) : null,
          botId: r.bot_id != null ? String(r.bot_id) : null,
          layer: String(r.layer) as MemoryEntry["layer"],
          title: String(r.title),
          content: String(r.content),
          validFromMs: Number(r.valid_from),
          validToMs: r.valid_until != null ? Number(r.valid_until) : null,
          recordedAtMs: Number(r.recorded_at),
          supersededAtMs: r.superseded_at != null ? Number(r.superseded_at) : null,
          provenance: String(r.provenance) as MemoryEntry["provenance"],
          worldScope: String(r.world_scope) as MemoryEntry["worldScope"],
          evidenceQuote: String(r.evidence_quote),
          sourceRef: r.source_ref != null ? String(r.source_ref) : undefined,
          confidence: Number(r.confidence),
          pinned: Number(r.pinned) === 1,
          decayScore: Number(r.decay_score),
          lifecycleState: (r.lifecycle_state === "archived" ? "archived" : "active") as MemoryEntry["lifecycleState"],
          archivedAtMs: r.archived_at_ms != null ? Number(r.archived_at_ms) : null,
          tags: JSON.parse(String(r.tags_json ?? "[]")) as string[],
        }))
      : [];

    const syntheses: LivingSynthesis[] = hasTable(db, "living_synthesis")
      ? (
          db
            .prepare(
              `SELECT ls.payload_json FROM living_synthesis ls
               INNER JOIN (
                 SELECT space_id, MAX(revision) AS max_rev FROM living_synthesis GROUP BY space_id
               ) latest ON ls.space_id = latest.space_id AND ls.revision = latest.max_rev
               ORDER BY ls.space_id ASC`,
            )
            .all() as Array<{ payload_json: string }>
        ).map((r) => JSON.parse(r.payload_json) as LivingSynthesis)
      : [];

    const tensions: TensionCard[] = hasTable(db, "tension_cards")
      ? (db.prepare(`SELECT * FROM tension_cards ORDER BY created_at_ms ASC`).all() as Array<Record<string, unknown>>).map(
          (r) => ({
            id: String(r.id),
            spaceId: String(r.space_id),
            compartmentId: String(r.compartment_id),
            predicate: String(r.predicate) as TensionCard["predicate"],
            deNounedSkeleton: String(r.de_nouned_skeleton),
            anchor: String(r.anchor),
            evidenceQuote: String(r.evidence_quote),
            confidence: Number(r.confidence),
            silenceThreshold: Number(r.silence_threshold),
            createdAtMs: Number(r.created_at_ms),
          }),
        )
      : [];

    return { memories, syntheses, tensions };
  } finally {
    db.close();
  }
}

function readNotesIfPresent(dataDir: string): ExportableNote[] {
  const candidates = [path.join(dataDir, "notes.sqlite"), path.join(dataDir, "cognition.sqlite")];
  const notes: ExportableNote[] = [];
  const seen = new Set<string>();

  for (const dbPath of candidates) {
    if (!fs.existsSync(dbPath)) continue;
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      if (!hasTable(db, "notes")) continue;
      const rows = db.prepare(`SELECT * FROM notes`).all() as Array<Record<string, unknown>>;
      const hasBlocks = hasTable(db, "note_blocks");
      for (const r of rows) {
        const id = String(r.id);
        if (seen.has(id)) continue;
        seen.add(id);
        let blocks: ExportableNote["blocks"];
        if (hasBlocks) {
          const bRows = db
            .prepare(`SELECT * FROM note_blocks WHERE note_id = ?`)
            .all(id) as Array<Record<string, unknown>>;
          blocks = bRows.map((b) => ({
            id: String(b.id),
            kind: b.kind != null ? String(b.kind) : undefined,
            author: b.author != null ? String(b.author) : undefined,
            text: String(b.content ?? b.text ?? ""),
          }));
        }
        notes.push({
          id,
          spaceId: String(r.space_id),
          title: String(r.title ?? id),
          markdown: r.markdown != null ? String(r.markdown) : undefined,
          blocks,
          revision: r.revision != null ? Number(r.revision) : undefined,
          createdAtMs: r.created_at_ms != null ? Number(r.created_at_ms) : undefined,
          updatedAtMs: r.updated_at_ms != null ? Number(r.updated_at_ms) : undefined,
        });
      }
    } finally {
      db.close();
    }
  }
  return notes;
}

function ensureSafeSubdirs(rootDir: string, relDirSegments: readonly string[]): void {
  let cur = rootDir;
  for (const seg of relDirSegments) {
    if (!seg || seg === "." || seg === "..") {
      throw new Error(`ExportPathEscapeBlocked: invalid segment '${seg}'`);
    }
    cur = path.join(cur, seg);
    try {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new Error(`ExportUnsafeTarget: refusing to traverse symlink or non-directory '${seg}'`);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        fs.mkdirSync(cur, { mode: 0o700 });
      } else {
        throw err;
      }
    }
  }
}

function writeExportFile(outputDir: string, relPosix: string, content: string, files: string[], redactor?: OutputRedactor): void {
  const segments = relPosix.split("/");
  const abs = path.resolve(outputDir, ...segments);
  if (abs !== outputDir && !abs.startsWith(`${outputDir}${path.sep}`)) {
    throw new Error(`ExportPathEscapeBlocked: ${relPosix}`);
  }
  ensureSafeSubdirs(outputDir, segments.slice(0, -1));
  const safeContent = redactor ? redactor.redactText(content) : content;
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0);
  const fd = fs.openSync(abs, flags, 0o600);
  try {
    if (process.platform !== "win32") fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, safeContent, "utf8");
  } finally {
    fs.closeSync(fd);
  }
  files.push(relPosix);
}

function renderSynthesisMarkdown(syn: LivingSynthesis): string {
  const lines = [
    renderFrontmatter({
      kind: "living_synthesis",
      id: syn.id,
      spaceId: syn.spaceId,
      revision: syn.revision,
      updatedAtMs: syn.updatedAtMs,
    }),
    `# Living Synthesis (rev ${syn.revision})`,
    "",
  ];
  for (const key of LIVING_SYNTHESIS_SECTIONS) {
    lines.push(`## ${SECTION_HEADINGS[key]}`, "");
    const secLines = syn[key];
    if (secLines.length === 0) {
      lines.push("- _(none)_", "");
      continue;
    }
    for (const l of secLines) {
      const badge = l.humanStated ? " `[humanStated]`" : "";
      lines.push(`- **${l.id}** (r${l.revision})${badge}: ${l.text}`);
      lines.push(`  - _Evidence_: "${l.evidenceQuote}"`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

function renderMemoriesMarkdown(title: string, spaceId: string | null, items: readonly MemoryEntry[]): string {
  const lines = [
    renderFrontmatter({
      kind: "memories",
      spaceId,
      count: items.length,
    }),
    `# ${title}`,
    "",
  ];
  for (const m of items) {
    lines.push(`## ${m.title} (\`${m.id}\`)`);
    lines.push(`- Scope: \`${m.scope}\` | Layer: \`${m.layer}\` | Provenance: \`${m.provenance}\` | Confidence: ${m.confidence}`);
    if (m.tags.length > 0) lines.push(`- Tags: ${m.tags.map((t) => `\`${t}\``).join(", ")}`);
    lines.push("", m.content, "");
    lines.push(`> Evidence: "${m.evidenceQuote}"`, "");
  }
  return lines.join("\n");
}

function renderDeliberationsMarkdown(spaceId: string, items: readonly Deliberation[]): string {
  const lines = [
    renderFrontmatter({ kind: "deliberations", spaceId, count: items.length }),
    `# Deliberations`,
    "",
  ];
  for (const d of items) {
    lines.push(`## ${d.question} (\`${d.id}\`)`);
    lines.push(`- Status: \`${d.status}\` | Authority Epoch: ${d.authorityEpoch}`);
    lines.push(`- **Chosen Option**: ${d.chosenOption}`);
    lines.push(`- **Rationale**: ${d.rationale}`);
    if (d.rejectedOptions.length > 0) {
      lines.push("- **Rejected Options**:");
      for (const r of d.rejectedOptions) lines.push(`  - ${r.option}: ${r.reason}`);
    }
    if (d.flipConditions.length > 0) {
      lines.push("- **Flip Conditions**:");
      for (const fc of d.flipConditions) {
        lines.push(`  - [${fc.triggered ? "TRIGGERED" : "watching"}] ${fc.condition}`);
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}

function renderCommitmentsMarkdown(spaceId: string, items: readonly Commitment[]): string {
  const lines = [
    renderFrontmatter({ kind: "commitments", spaceId, count: items.length }),
    `# Commitments`,
    "",
  ];
  for (const c of items) {
    lines.push(`- **[${c.status}]** (${c.direction} / ${c.posture}) ${c.title} (\`${c.id}\`)`);
    if (c.counterparty) lines.push(`  - Counterparty: ${c.counterparty}`);
    if (c.dueAtMs) lines.push(`  - Due: ${new Date(c.dueAtMs).toISOString()}`);
    if (c.description) lines.push(`  - Details: ${c.description}`);
  }
  lines.push("");
  return lines.join("\n");
}

function renderTensionsMarkdown(spaceId: string, items: readonly TensionCard[]): string {
  const lines = [
    renderFrontmatter({ kind: "tensions", spaceId, count: items.length }),
    `# Structural Tension Cards`,
    "",
  ];
  for (const t of items) {
    lines.push(`## ${t.predicate} (\`${t.id}\`)`);
    lines.push(`- Anchor: ${t.anchor} | Confidence: ${t.confidence}`);
    lines.push(`- Skeleton: ${t.deNounedSkeleton}`);
    lines.push(`> Evidence: "${t.evidenceQuote}"`, "");
  }
  return lines.join("\n");
}

function renderNoteMarkdown(note: ExportableNote): string {
  const body =
    note.markdown ??
    (note.blocks ?? [])
      .map((b) => (b.author ? `<!-- block:${b.id} author:${b.author} -->\n${b.text}` : b.text))
      .join("\n\n");
  return [
    renderFrontmatter({
      kind: "note",
      id: note.id,
      spaceId: note.spaceId,
      title: note.title,
      revision: note.revision,
      tags: note.tags ?? [],
      createdAtMs: note.createdAtMs,
      updatedAtMs: note.updatedAtMs,
    }),
    `# ${note.title}`,
    "",
    body,
    "",
  ].join("\n");
}

/**
 * Lossless open-format Markdown (YAML frontmatter) + JSON exporter (F-08.07).
 * Strictly excludes all local secrets/credentials (`excludedSecrets: true`) with zero vendor lock-in.
 */
export function exportOpenArchive(opts: ExportOpenArchiveOptions): OpenExportSummary {
  const outputDir = path.resolve(opts.outputDir);
  let existed = false;
  try {
    const st = fs.lstatSync(outputDir);
    existed = true;
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error("ExportUnsafeTarget: outputDir is a symlink or non-directory");
    }
    if (fs.readdirSync(outputDir).length > 0) {
      throw new Error("ExportTargetNotEmpty: outputDir must be empty to prevent overwriting existing files");
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  if (!existed) {
    fs.mkdirSync(outputDir, { recursive: true, mode: 0o700 });
  }
  const now = (opts.nowMs ?? (() => Date.now()))();

  const fromDaemon = opts.dataDir ? readDaemonTables(path.resolve(opts.dataDir)) : { spaces: [], deliberations: [], commitments: [] };
  const fromCognition = opts.dataDir ? readCognitionTables(path.resolve(opts.dataDir)) : { memories: [], syntheses: [], tensions: [] };
  const fromNotes = opts.dataDir ? readNotesIfPresent(path.resolve(opts.dataDir)) : [];

  const spaces = [...(opts.sources?.spaces ?? fromDaemon.spaces)];
  const notes = [...(opts.sources?.notes ?? fromNotes)];
  const memories = [...(opts.sources?.memories ?? fromCognition.memories)];
  const syntheses = [...(opts.sources?.syntheses ?? fromCognition.syntheses)];
  const deliberations = [...(opts.sources?.deliberations ?? fromDaemon.deliberations)];
  const commitments = [...(opts.sources?.commitments ?? fromDaemon.commitments)];
  const tensions = [...(opts.sources?.tensions ?? fromCognition.tensions)];

  const files: string[] = [];
  const write = (rel: string, content: string) => writeExportFile(outputDir, rel, content, files, opts.redactor);

  // 1. Canonical lossless JSON collections
  write("data/spaces.json", JSON.stringify(spaces, null, 2));
  write("data/notes.json", JSON.stringify(notes, null, 2));
  write("data/memories.json", JSON.stringify(memories, null, 2));
  write("data/syntheses.json", JSON.stringify(syntheses, null, 2));
  write("data/deliberations.json", JSON.stringify(deliberations, null, 2));
  write("data/commitments.json", JSON.stringify(commitments, null, 2));
  write("data/tensions.json", JSON.stringify(tensions, null, 2));

  // 2. Per-space human-readable Markdown with YAML frontmatter
  const usedSlugs = new Set<string>();
  for (const space of spaces) {
    let slug = `${sanitizeSlug(space.name)}_${sanitizeSlug(space.id).slice(0, 12)}`;
    let suffix = 1;
    while (usedSlugs.has(slug)) {
      slug = `${sanitizeSlug(space.name)}_${sanitizeSlug(space.id).slice(0, 12)}_${suffix++}`;
    }
    usedSlugs.add(slug);

    const spaceMd = [
      renderFrontmatter({
        kind: "space",
        id: space.id,
        name: space.name,
        status: space.status,
        isCodeSpace: space.isCodeSpace,
        tags: space.tags,
        createdAtMs: space.createdAtMs,
        updatedAtMs: space.updatedAtMs,
      }),
      `# ${space.name}`,
      "",
      space.description ? `${space.description}\n` : "",
    ].join("\n");
    write(`spaces/${slug}/space.md`, spaceMd);

    const spaceSyn = syntheses.find((s) => s.spaceId === space.id);
    if (spaceSyn) write(`spaces/${slug}/synthesis.md`, renderSynthesisMarkdown(spaceSyn));

    const spaceMems = memories.filter((m) => m.spaceId === space.id);
    if (spaceMems.length > 0) {
      write(`spaces/${slug}/memories.md`, renderMemoriesMarkdown(`${space.name} — Memories`, space.id, spaceMems));
    }

    const spaceDlbs = deliberations.filter((d) => d.spaceId === space.id);
    if (spaceDlbs.length > 0) write(`spaces/${slug}/deliberations.md`, renderDeliberationsMarkdown(space.id, spaceDlbs));

    const spaceComms = commitments.filter((c) => c.spaceId === space.id);
    if (spaceComms.length > 0) write(`spaces/${slug}/commitments.md`, renderCommitmentsMarkdown(space.id, spaceComms));

    const spaceTensions = tensions.filter((t) => t.spaceId === space.id);
    if (spaceTensions.length > 0) write(`spaces/${slug}/tensions.md`, renderTensionsMarkdown(space.id, spaceTensions));

    const spaceNotes = notes.filter((n) => n.spaceId === space.id);
    const usedNoteSlugs = new Set<string>();
    for (const note of spaceNotes) {
      const baseSlug = sanitizeSlug(note.id);
      let noteSlug = baseSlug;
      let nSuffix = 1;
      while (usedNoteSlugs.has(noteSlug)) {
        noteSlug = `${baseSlug}_${nSuffix++}`;
      }
      usedNoteSlugs.add(noteSlug);
      write(`spaces/${slug}/notes/${noteSlug}.md`, renderNoteMarkdown(note));
    }
  }

  // 3. Global (non-space) memories
  const globalMemories = memories.filter((m) => !m.spaceId);
  if (globalMemories.length > 0) {
    write("global/memories.md", renderMemoriesMarkdown("Global Memories", null, globalMemories));
  }

  // 4. Index README + manifest.json
  const counts = {
    spaces: spaces.length,
    notes: notes.length,
    memories: memories.length,
    syntheses: syntheses.length,
    deliberations: deliberations.length,
    commitments: commitments.length,
    tensions: tensions.length,
  };
  const readme = [
    renderFrontmatter({
      kind: "silan_open_export",
      formatVersion: 1,
      exportedAtMs: now,
      excludedSecrets: true,
    }),
    "# Silan Open Data Export",
    "",
    `- Spaces: ${counts.spaces}`,
    `- Notes: ${counts.notes}`,
    `- Memories: ${counts.memories}`,
    `- Living Syntheses: ${counts.syntheses}`,
    `- Deliberations: ${counts.deliberations}`,
    `- Commitments: ${counts.commitments}`,
    `- Tension Cards: ${counts.tensions}`,
    "",
    "> Zero vendor lock-in. Local credentials and master keys are strictly excluded from this export.",
    "",
  ].join("\n");
  write("README.md", readme);

  const summary = OpenExportSummarySchema.parse({
    formatVersion: 1,
    exportedAtMs: now,
    outputDir,
    excludedSecrets: true,
    counts,
    files: [...files, "manifest.json"].sort(),
  });
  writeExportFile(outputDir, "manifest.json", JSON.stringify(summary, null, 2), [], opts.redactor);
  return summary;
}
