import fs from "node:fs";
import path from "node:path";
import type { OpenExportSummary } from "../../../contracts/src/v03-sovereignty.ts";
import { OpenExportSummarySchema } from "../../../contracts/src/v03-sovereignty.ts";
import type { OutputRedactor } from "../../../secrets/src/index.ts";
import {
  collectShreddedState,
  isBotTombstone,
  isExcludedCompartment,
  isSpaceTombstone,
  mergeCommitments,
  readClipperExportEntities,
  readCognitionExportEntities,
  readDaemonExportEntities,
  readNotesIfPresent,
  sanitizeExportSlug,
} from "./open-export-entities.ts";
import {
  renderBotMarkdown,
  renderChatTurnsMarkdown,
  renderClippedSourcesMarkdown,
  renderCommitmentsMarkdown,
  renderDeliberationsMarkdown,
  renderFrontmatter,
  renderMandatesMarkdown,
  renderMarginNotesMarkdown,
  renderMemoriesMarkdown,
  renderNoteMarkdown,
  renderSpaceBotsMarkdown,
  renderSynthesisMarkdown,
  renderTensionsMarkdown,
  renderWorkstreamsMarkdown,
} from "./open-export-render.ts";
import type { ExportOpenArchiveOptions } from "./types.ts";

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

/**
 * Lossless open-format Markdown (YAML frontmatter) + JSON exporter (F-08.07).
 * Preserves Unicode/CJK slugs, strictly excludes secrets & shredded/pending-shred compartments,
 * and exports all user-owned entities with zero vendor lock-in.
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
  const resolvedDataDir = opts.dataDir ? path.resolve(opts.dataDir) : undefined;
  const shredded = collectShreddedState(resolvedDataDir);

  const fromDaemon = resolvedDataDir
    ? readDaemonExportEntities(resolvedDataDir)
    : {
        spaces: [], bots: [], spaceBots: [], mandates: [], deliberations: [],
        legacyCommitments: [], chatTurns: [], botChatTurns: [], workstreams: [],
      };
  const fromCognition = resolvedDataDir
    ? readCognitionExportEntities(resolvedDataDir)
    : {
        memories: [], syntheses: [], tensions: [], ledgerCommitments: [], marginNotes: [],
        marginNoteCompartmentLinks: new Map<string, string[]>(),
      };
  const fromNotes = resolvedDataDir ? readNotesIfPresent(resolvedDataDir) : [];
  const fromClipper = resolvedDataDir ? readClipperExportEntities(resolvedDataDir) : [];

  const rawSpaces = [...(opts.sources?.spaces ?? fromDaemon.spaces)];
  for (const sp of rawSpaces) {
    if (isSpaceTombstone(sp) || isExcludedCompartment(sp.compartmentId, shredded)) {
      shredded.spaceIds.add(sp.id);
      shredded.compartments.add(sp.compartmentId);
    }
  }
  const rawBots = [...(opts.sources?.bots ?? fromDaemon.bots)];
  for (const bot of rawBots) {
    if (isBotTombstone(bot) || isExcludedCompartment(bot.compartmentId, shredded)) {
      shredded.botIds.add(bot.id);
      shredded.compartments.add(bot.compartmentId);
    }
  }

  const spaces = rawSpaces.filter((s) => !isSpaceTombstone(s) && !shredded.spaceIds.has(s.id) && !isExcludedCompartment(s.compartmentId, shredded));
  const bots = rawBots.filter((b) => !isBotTombstone(b) && !shredded.botIds.has(b.id) && !isExcludedCompartment(b.compartmentId, shredded));
  const botsById = new Map(bots.map((b) => [b.id, b]));

  const spaceBots = [...(opts.sources?.spaceBots ?? fromDaemon.spaceBots)].filter(
    (sb) => !shredded.spaceIds.has(sb.spaceId) && !shredded.botIds.has(sb.botId),
  );
  const mandates = [...(opts.sources?.mandates ?? fromDaemon.mandates)].filter(
    (m) => !shredded.spaceIds.has(m.spaceId),
  );
  const deliberations = [...(opts.sources?.deliberations ?? fromDaemon.deliberations)].filter(
    (d) => !shredded.spaceIds.has(d.spaceId),
  );
  const mergedCommitments = opts.sources?.commitments
    ? mergeCommitments(opts.sources.commitments, fromDaemon.legacyCommitments)
    : mergeCommitments(fromCognition.ledgerCommitments, fromDaemon.legacyCommitments);
  const commitments = mergedCommitments.filter(
    (c) => !shredded.spaceIds.has(c.spaceId) && !isExcludedCompartment(c.compartmentId, shredded),
  );
  const memories = [...(opts.sources?.memories ?? fromCognition.memories)].filter(
    (m) =>
      !isExcludedCompartment(m.compartmentId, shredded) &&
      (!m.spaceId || !shredded.spaceIds.has(m.spaceId)) &&
      (!m.botId || !shredded.botIds.has(m.botId)),
  );
  const syntheses = [...(opts.sources?.syntheses ?? fromCognition.syntheses)].filter(
    (s) => !shredded.spaceIds.has(s.spaceId) && !isExcludedCompartment(s.compartmentId, shredded),
  );
  const tensions = [...(opts.sources?.tensions ?? fromCognition.tensions)].filter(
    (t) => !shredded.spaceIds.has(t.spaceId) && !isExcludedCompartment(t.compartmentId, shredded),
  );
  const notes = [...(opts.sources?.notes ?? fromNotes)].filter(
    (n) => !shredded.spaceIds.has(n.spaceId) && !isExcludedCompartment(n.compartmentId, shredded),
  );
  const filterTurnCitations = (citations: unknown): unknown => {
    if (!Array.isArray(citations)) return citations;
    return citations.filter((entry) => {
      if (!entry || typeof entry !== "object") return true;
      const rec = entry as { compartmentId?: unknown; botId?: unknown };
      if (typeof rec.compartmentId === "string" && isExcludedCompartment(rec.compartmentId, shredded)) return false;
      if (typeof rec.botId === "string" && shredded.botIds.has(rec.botId)) return false;
      return true;
    });
  };
  const chatTurns = [...(opts.sources?.chatTurns ?? fromDaemon.chatTurns)]
    .filter((t) => {
      if (shredded.spaceIds.has(t.spaceId) || isExcludedCompartment(t.compartmentId, shredded)) return false;
      const speakerBotId = (t.speaker as { botId?: unknown } | null | undefined)?.botId;
      if (typeof speakerBotId === "string" && shredded.botIds.has(speakerBotId)) return false;
      return true;
    })
    .map((t) => (Array.isArray(t.citations) ? { ...t, citations: filterTurnCitations(t.citations) } : t));
  const botChatTurns = [...(opts.sources?.botChatTurns ?? fromDaemon.botChatTurns)]
    .filter((t) => !shredded.botIds.has(t.botId) && !isExcludedCompartment(t.compartmentId, shredded))
    .map((t) => (Array.isArray(t.citations) ? { ...t, citations: filterTurnCitations(t.citations) } : t));
  const marginNotes = [...(opts.sources?.marginNotes ?? fromCognition.marginNotes)].filter((m) => {
    if (shredded.spaceIds.has(m.spaceId) || isExcludedCompartment(m.compartmentId, shredded)) return false;
    const linked = fromCognition.marginNoteCompartmentLinks.get(m.id);
    return !linked || !linked.some((cmp) => isExcludedCompartment(cmp, shredded));
  });
  const clippedSources = [...(opts.sources?.clippedSources ?? fromClipper)].filter(
    (c) => !shredded.spaceIds.has(c.spaceId) && !isExcludedCompartment(c.compartmentId, shredded),
  );
  const workstreams = [...(opts.sources?.workstreams ?? fromDaemon.workstreams)].filter(
    (w) =>
      !shredded.spaceIds.has(w.spaceId) &&
      !isExcludedCompartment(w.compartmentId, shredded) &&
      (!w.botId || !shredded.botIds.has(w.botId)),
  );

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
  write("data/bots.json", JSON.stringify(bots, null, 2));
  write("data/space_bots.json", JSON.stringify(spaceBots, null, 2));
  write("data/mandates.json", JSON.stringify(mandates, null, 2));
  write("data/chat_turns.json", JSON.stringify(chatTurns, null, 2));
  write("data/bot_chat_turns.json", JSON.stringify(botChatTurns, null, 2));
  write("data/margin_notes.json", JSON.stringify(marginNotes, null, 2));
  write("data/clipped_sources.json", JSON.stringify(clippedSources, null, 2));
  write("data/workstreams.json", JSON.stringify(workstreams, null, 2));

  // 2. Per-space human-readable Markdown with YAML frontmatter (Unicode/CJK-safe slugs)
  const usedSlugs = new Set<string>();
  for (const space of spaces) {
    const baseSlug = `${sanitizeExportSlug(space.name, "space")}_${sanitizeExportSlug(space.id, "id").slice(0, 12)}`;
    let slug = baseSlug;
    let suffix = 1;
    while (usedSlugs.has(slug)) slug = `${baseSlug}_${suffix++}`;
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
    if (spaceMems.length > 0) write(`spaces/${slug}/memories.md`, renderMemoriesMarkdown(`${space.name} — Memories`, space.id, spaceMems));

    const spaceMandates = mandates.filter((m) => m.spaceId === space.id);
    if (spaceMandates.length > 0) write(`spaces/${slug}/mandates.md`, renderMandatesMarkdown(space.id, spaceMandates));

    const spaceDlbs = deliberations.filter((d) => d.spaceId === space.id);
    if (spaceDlbs.length > 0) write(`spaces/${slug}/deliberations.md`, renderDeliberationsMarkdown(space.id, spaceDlbs));

    const spaceComms = commitments.filter((c) => c.spaceId === space.id);
    if (spaceComms.length > 0) write(`spaces/${slug}/commitments.md`, renderCommitmentsMarkdown(space.id, spaceComms));

    const spaceTensions = tensions.filter((t) => t.spaceId === space.id);
    if (spaceTensions.length > 0) write(`spaces/${slug}/tensions.md`, renderTensionsMarkdown(space.id, spaceTensions));

    const mountedBots = spaceBots.filter((sb) => sb.spaceId === space.id);
    if (mountedBots.length > 0) write(`spaces/${slug}/space_bots.md`, renderSpaceBotsMarkdown(space.id, mountedBots, botsById));

    const spaceTurns = chatTurns.filter((t) => t.spaceId === space.id);
    if (spaceTurns.length > 0) write(`spaces/${slug}/chat_turns.md`, renderChatTurnsMarkdown("chat_turns", "spaceId", space.id, spaceTurns));

    const spaceMargins = marginNotes.filter((m) => m.spaceId === space.id);
    if (spaceMargins.length > 0) write(`spaces/${slug}/margin_notes.md`, renderMarginNotesMarkdown(space.id, spaceMargins));

    const spaceClips = clippedSources.filter((c) => c.spaceId === space.id);
    if (spaceClips.length > 0) write(`spaces/${slug}/clipped_sources.md`, renderClippedSourcesMarkdown(space.id, spaceClips));

    const spaceWorkstreams = workstreams.filter((w) => w.spaceId === space.id);
    if (spaceWorkstreams.length > 0) write(`spaces/${slug}/workstreams.md`, renderWorkstreamsMarkdown(space.id, spaceWorkstreams));

    const spaceNotes = notes.filter((n) => n.spaceId === space.id);
    const usedNoteSlugs = new Set<string>();
    for (const note of spaceNotes) {
      const baseNoteSlug = sanitizeExportSlug(note.id, "note");
      let noteSlug = baseNoteSlug;
      let nSuffix = 1;
      while (usedNoteSlugs.has(noteSlug)) noteSlug = `${baseNoteSlug}_${nSuffix++}`;
      usedNoteSlugs.add(noteSlug);
      write(`spaces/${slug}/notes/${noteSlug}.md`, renderNoteMarkdown(note));
    }
  }

  // 3. Per-bot human-readable Markdown (Unicode/CJK-safe slugs)
  const usedBotSlugs = new Set<string>();
  for (const bot of bots) {
    const baseBotSlug = `${sanitizeExportSlug(bot.name, "bot")}_${sanitizeExportSlug(bot.id, "id").slice(0, 12)}`;
    let botSlug = baseBotSlug;
    let bSuffix = 1;
    while (usedBotSlugs.has(botSlug)) botSlug = `${baseBotSlug}_${bSuffix++}`;
    usedBotSlugs.add(botSlug);
    write(`bots/${botSlug}/bot.md`, renderBotMarkdown(bot));

    const botPrivateMems = memories.filter((m) => m.botId === bot.id && !m.spaceId);
    if (botPrivateMems.length > 0) {
      write(`bots/${botSlug}/memories.md`, renderMemoriesMarkdown(`${bot.name} — Private Memories`, null, botPrivateMems));
    }
    const directTurns = botChatTurns.filter((t) => t.botId === bot.id);
    if (directTurns.length > 0) {
      write(`bots/${botSlug}/chat_turns.md`, renderChatTurnsMarkdown("bot_chat_turns", "botId", bot.id, directTurns));
    }
  }

  // 4. Global (non-space, non-bot) memories
  const globalMemories = memories.filter((m) => !m.spaceId && !m.botId);
  if (globalMemories.length > 0) {
    write("global/memories.md", renderMemoriesMarkdown("Global Memories", null, globalMemories));
  }

  // 5. Index README + manifest.json
  const counts = {
    spaces: spaces.length,
    notes: notes.length,
    memories: memories.length,
    syntheses: syntheses.length,
    deliberations: deliberations.length,
    commitments: commitments.length,
    tensions: tensions.length,
    bots: bots.length,
    spaceBots: spaceBots.length,
    mandates: mandates.length,
    chatTurns: chatTurns.length,
    botChatTurns: botChatTurns.length,
    marginNotes: marginNotes.length,
    clippedSources: clippedSources.length,
    workstreams: workstreams.length,
  };
  const readme = [
    renderFrontmatter({ kind: "silan_open_export", formatVersion: 1, exportedAtMs: now, excludedSecrets: true }),
    "# Silan Open Data Export",
    "",
    `- Spaces: ${counts.spaces}`,
    `- Bots: ${counts.bots} (Mounted Links: ${counts.spaceBots})`,
    `- Notes: ${counts.notes}`,
    `- Memories: ${counts.memories}`,
    `- Living Syntheses: ${counts.syntheses}`,
    `- Mandates: ${counts.mandates}`,
    `- Deliberations: ${counts.deliberations}`,
    `- Commitments: ${counts.commitments}`,
    `- Tension Cards: ${counts.tensions}`,
    `- Chat Turns: ${counts.chatTurns} (Bot Direct Turns: ${counts.botChatTurns})`,
    `- Margin Notes: ${counts.marginNotes}`,
    `- Clipped Sources: ${counts.clippedSources}`,
    `- Workstreams: ${counts.workstreams}`,
    "",
    "> Zero vendor lock-in. Local credentials, master keys, and shredded compartments are strictly excluded from this export.",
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
