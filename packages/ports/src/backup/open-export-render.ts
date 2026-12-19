import type {
  Bot,
  ClippedSourceRecord,
  Deliberation,
  LivingSynthesis,
  Mandate,
  MarginNote,
  MemoryEntry,
  SpaceBot,
  TensionCard,
  WorkstreamBinding,
} from "../../../contracts/src/index.ts";
import { LIVING_SYNTHESIS_SECTIONS } from "../../../contracts/src/index.ts";
import type {
  ExportableBotChatTurn,
  ExportableChatTurn,
  ExportableCommitment,
  ExportableNote,
} from "./types.ts";

const SECTION_HEADINGS: Readonly<Record<(typeof LIVING_SYNTHESIS_SECTIONS)[number], string>> = {
  goalAndJudgment: "1. Goal & Current Judgment",
  verifiedFacts: "2. Verified Facts",
  openTensions: "3. Open Tensions",
  rejectedOptions: "4. Rejected Options & Rationale",
  blockersAndNextStep: "5. Blockers & Next Step",
  knownGaps: "6. Known Gaps",
};

export function yamlScalar(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

export function renderFrontmatter(fields: Readonly<Record<string, unknown>>): string {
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

export function renderSynthesisMarkdown(syn: LivingSynthesis): string {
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

export function renderMemoriesMarkdown(title: string, spaceId: string | null, items: readonly MemoryEntry[]): string {
  const lines = [
    renderFrontmatter({ kind: "memories", spaceId, count: items.length }),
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

export function renderDeliberationsMarkdown(spaceId: string, items: readonly Deliberation[]): string {
  const lines = [
    renderFrontmatter({ kind: "deliberations", spaceId, count: items.length }),
    "# Deliberations",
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

export function renderCommitmentsMarkdown(spaceId: string, items: readonly ExportableCommitment[]): string {
  const lines = [
    renderFrontmatter({ kind: "commitments", spaceId, count: items.length }),
    "# Commitments",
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

export function renderTensionsMarkdown(spaceId: string, items: readonly TensionCard[]): string {
  const lines = [
    renderFrontmatter({ kind: "tensions", spaceId, count: items.length }),
    "# Structural Tension Cards",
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

export function renderNoteMarkdown(note: ExportableNote): string {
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

export function renderBotMarkdown(bot: Bot): string {
  const lines = [
    renderFrontmatter({
      kind: "bot",
      id: bot.id,
      name: bot.name,
      handle: bot.handle,
      discipline: bot.discipline,
      lifecycleState: bot.lifecycleState,
      defaultProvider: bot.defaultProvider,
      defaultModel: bot.defaultModel,
      defaultHarness: bot.defaultHarness,
      tags: bot.tags,
      createdAtMs: bot.createdAtMs,
      updatedAtMs: bot.updatedAtMs,
    }),
    `# ${bot.name} (@${bot.handle})`,
    "",
  ];
  if (bot.description) lines.push(bot.description, "");
  lines.push("## Persona Prompt", "", bot.personaPrompt, "");
  return lines.join("\n");
}

export function renderSpaceBotsMarkdown(spaceId: string, items: readonly SpaceBot[], botsById: ReadonlyMap<string, Bot>): string {
  const lines = [renderFrontmatter({ kind: "space_bots", spaceId, count: items.length }), "# Mounted Bots", ""];
  for (const sb of items) {
    const bot = botsById.get(sb.botId);
    const label = bot ? `${bot.name} (@${bot.handle})` : sb.botId;
    lines.push(`- **${label}** (\`${sb.botId}\`) — status: \`${sb.status}\`${sb.roleLabel ? ` | role: ${sb.roleLabel}` : ""}`);
  }
  lines.push("");
  return lines.join("\n");
}

export function renderMandatesMarkdown(spaceId: string, items: readonly Mandate[]): string {
  const lines = [renderFrontmatter({ kind: "mandates", spaceId, count: items.length }), "# Mandates", ""];
  for (const m of items) {
    lines.push(`## ${m.title} (\`${m.id}\`)`);
    lines.push(`- Status: \`${m.status}\` | Authority Epoch: ${m.authorityEpoch}`);
    lines.push("", m.statement, "");
    if (m.constraints.length > 0) {
      lines.push("- **Constraints**:");
      for (const c of m.constraints) lines.push(`  - ${c}`);
      lines.push("");
    }
  }
  return lines.join("\n");
}

export function renderChatTurnsMarkdown(
  kind: "chat_turns" | "bot_chat_turns",
  ownerKey: "spaceId" | "botId",
  ownerId: string,
  turns: ReadonlyArray<ExportableChatTurn | ExportableBotChatTurn>,
): string {
  const lines = [
    renderFrontmatter({ kind, [ownerKey]: ownerId, count: turns.length }),
    kind === "chat_turns" ? "# Space Chat History" : "# Bot Direct Chat History",
    "",
  ];
  for (const t of turns) {
    lines.push(`## ${new Date(t.createdAtMs).toISOString()} · \`${t.conversationId}\` (\`${t.id}\`)`);
    lines.push("", "**User**:", "", t.userPrompt, "", "**Assistant**:", "", t.assistantReply, "");
  }
  return lines.join("\n");
}

export function renderMarginNotesMarkdown(spaceId: string, items: readonly MarginNote[]): string {
  const lines = [renderFrontmatter({ kind: "margin_notes", spaceId, count: items.length }), "# Margin Notes", ""];
  for (const m of items) {
    lines.push(`## ${m.title} (\`${m.id}\`)`);
    lines.push(`- Note: \`${m.noteId}\` | Trigger: \`${m.trigger}\` | Status: \`${m.status}\``);
    lines.push("", m.body, "", `> Evidence: "${m.evidenceQuote}"`, "");
  }
  return lines.join("\n");
}

export function renderClippedSourcesMarkdown(spaceId: string, items: readonly ClippedSourceRecord[]): string {
  const lines = [renderFrontmatter({ kind: "clipped_sources", spaceId, count: items.length }), "# Clipped Sources", ""];
  for (const c of items) {
    lines.push(`## ${c.title} (\`${c.id}\`)`);
    lines.push(`- URL: ${c.canonicalUrl} | Clipped: ${new Date(c.clippedAtMs).toISOString()}`);
    lines.push("", c.markdown || c.excerpt, "");
  }
  return lines.join("\n");
}

export function renderWorkstreamsMarkdown(spaceId: string, items: readonly WorkstreamBinding[]): string {
  const lines = [renderFrontmatter({ kind: "workstreams", spaceId, count: items.length }), "# Workstreams", ""];
  for (const w of items) {
    lines.push(`## ${w.label} (\`${w.id}\`)`);
    lines.push(`- Conversation: \`${w.conversationId}\` | Status: \`${w.lifecycleState}\` | Generation: ${w.generation}`);
    if (w.botId) lines.push(`- Bot: \`${w.botId}\``);
    if (w.watchGlobs.length > 0) lines.push(`- Watch Globs: ${w.watchGlobs.map((g) => `\`${g}\``).join(", ")}`);
    if (w.contractGlobs.length > 0) lines.push(`- Contract Globs: ${w.contractGlobs.map((g) => `\`${g}\``).join(", ")}`);
    lines.push("");
  }
  return lines.join("\n");
}
