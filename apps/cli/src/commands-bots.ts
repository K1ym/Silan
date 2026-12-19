import type { Bot, Space, SpaceBot, WorkstreamBinding } from "../../../packages/contracts/src/index.ts";
import { CliUsageError, getMultiFlag, getStringFlag, hasBoolFlag } from "./argv.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";
import { resolveTargetSpace } from "./commands-sec-fs.ts";
import { handleWorkstreamDriftSubcommand } from "./commands-workstream-drift.ts";
import { formatKeyValues, formatTable } from "./format.ts";

export async function handleBotCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const sub = rest[0];
  const client = ctx.getClient();

  if (sub === "list" || sub === "ls") {
    const qs = hasBoolFlag(ctx.parsed, "archived") || hasBoolFlag(ctx.parsed, "include-archived")
      ? "?includeArchived=true"
      : "";
    const res = await client.requestJson<{ bots: Bot[] }>("GET", `/api/bots${qs}`);
    return {
      data: res,
      text: formatTable(
        ["ID", "HANDLE", "NAME", "STATE", "HARNESS", "COMPARTMENT"],
        res.bots.map((b) => [b.id, `@${b.handle}`, b.name, b.lifecycleState, b.defaultHarness, b.compartmentId]),
      ),
    };
  }

  if (sub === "create") {
    const name = rest[1] ?? getStringFlag(ctx.parsed, "name");
    const personaPrompt = getStringFlag(ctx.parsed, "persona");
    if (!name || !personaPrompt) {
      throw new CliUsageError(
        "Usage: silan bot create <name> --persona <prompt> [--handle <h>] [--discipline <d>] [--provider <p>] [--model <m>] [--harness <h>] [--id <id>]",
      );
    }
    const body: Record<string, unknown> = {
      name,
      personaPrompt,
      tags: getMultiFlag(ctx.parsed, "tag"),
      toolWhitelist: getMultiFlag(ctx.parsed, "tool"),
    };
    const id = getStringFlag(ctx.parsed, "id");
    const handle = getStringFlag(ctx.parsed, "handle");
    const discipline = getStringFlag(ctx.parsed, "discipline");
    const description = getStringFlag(ctx.parsed, "description");
    const provider = getStringFlag(ctx.parsed, "provider");
    const model = getStringFlag(ctx.parsed, "model");
    const harness = getStringFlag(ctx.parsed, "harness");
    if (id) body.id = id;
    if (handle) body.handle = handle;
    if (discipline) body.discipline = discipline;
    if (description) body.description = description;
    if (provider) body.defaultProvider = provider;
    if (model) body.defaultModel = model;
    if (harness) body.defaultHarness = harness;
    if (hasBoolFlag(ctx.parsed, "private-from-brain")) {
      body.disclosurePolicy = { shareWithBrain: false };
    }

    const res = await client.requestJson<{ bot: Bot }>("POST", "/api/bots", body);
    const b = res.bot;
    return {
      data: res,
      text: formatKeyValues([
        ["Bot ID", b.id],
        ["Handle", `@${b.handle}`],
        ["Name", b.name],
        ["Compartment", b.compartmentId],
        ["Harness", b.defaultHarness],
        ["Lifecycle", b.lifecycleState],
      ]),
    };
  }

  if (sub === "show" || sub === "get") {
    const botId = rest[1];
    if (!botId) throw new CliUsageError("Usage: silan bot show <botId>");
    const res = await client.requestJson<{ bot: Bot; spaces: SpaceBot[]; archivedMemoryCount: number }>(
      "GET",
      `/api/bots/${encodeURIComponent(botId)}`,
    );
    const b = res.bot;
    return {
      data: res,
      text: formatKeyValues([
        ["Bot ID", b.id],
        ["Handle", `@${b.handle}`],
        ["Name", b.name],
        ["Lifecycle", b.lifecycleState],
        ["Compartment", b.compartmentId],
        ["Model / Harness", `${b.defaultProvider ?? "-"}/${b.defaultModel ?? "-"} (${b.defaultHarness})`],
        ["Mounted Spaces", res.spaces.map((s) => s.spaceId).join(", ") || "(none)"],
        ["Archived Memories", res.archivedMemoryCount],
      ]),
    };
  }

  if (sub === "archive" || sub === "wake") {
    const botId = rest[1];
    if (!botId) throw new CliUsageError(`Usage: silan bot ${sub} <botId> [--reason <text>]`);
    const reason = getStringFlag(ctx.parsed, "reason");
    const res = await client.requestJson<{ bot: Bot }>(
      "POST",
      `/api/bots/${encodeURIComponent(botId)}/${sub}`,
      reason ? { reason } : {},
    );
    return {
      data: res,
      text: formatKeyValues([
        ["Bot ID", res.bot.id],
        ["Lifecycle", res.bot.lifecycleState],
        ["Archived At", res.bot.archivedAtMs ?? "-"],
      ]),
    };
  }

  if (sub === "attach") {
    const spaceId = getStringFlag(ctx.parsed, "space") ?? rest[1];
    const botId = getStringFlag(ctx.parsed, "bot") ?? rest[2];
    if (!spaceId || !botId) {
      throw new CliUsageError("Usage: silan bot attach <spaceId> <botId> [--role <label>] [--provider <p>] [--model <m>] [--harness <h>]");
    }
    const body: Record<string, unknown> = { botId };
    const roleLabel = getStringFlag(ctx.parsed, "role");
    const provider = getStringFlag(ctx.parsed, "provider");
    const model = getStringFlag(ctx.parsed, "model");
    const harness = getStringFlag(ctx.parsed, "harness");
    if (roleLabel) body.roleLabel = roleLabel;
    if (provider) body.providerOverride = provider;
    if (model) body.modelOverride = model;
    if (harness) body.harnessOverride = harness;
    const res = await client.requestJson<{ spaceBot: SpaceBot }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/bots`,
      body,
    );
    return {
      data: res,
      text: formatKeyValues([
        ["Space ID", res.spaceBot.spaceId],
        ["Bot ID", res.spaceBot.botId],
        ["Status", res.spaceBot.status],
        ["Auto Attached", res.spaceBot.autoAttached],
      ]),
    };
  }

  if (sub === "detach") {
    const spaceId = getStringFlag(ctx.parsed, "space") ?? rest[1];
    const botId = getStringFlag(ctx.parsed, "bot") ?? rest[2];
    if (!spaceId || !botId) throw new CliUsageError("Usage: silan bot detach <spaceId> <botId>");
    const res = await client.requestJson<{ detached: boolean }>(
      "DELETE",
      `/api/spaces/${encodeURIComponent(spaceId)}/bots/${encodeURIComponent(botId)}`,
    );
    return { data: res, text: `Detached bot ${botId} from space ${spaceId}\n` };
  }

  if (sub === "members") {
    const spaceId = rest[1] ?? getStringFlag(ctx.parsed, "space") ?? (await resolveTargetSpace(ctx)).id;
    const res = await client.requestJson<{ spaceBots: Array<SpaceBot & { bot: Bot | null }> }>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/bots`,
    );
    return {
      data: res,
      text: formatTable(
        ["BOT ID", "HANDLE", "STATUS", "AUTO", "ROLE"],
        res.spaceBots.map((sb) => [
          sb.botId,
          sb.bot ? `@${sb.bot.handle}` : "-",
          sb.status,
          String(sb.autoAttached),
          sb.roleLabel ?? "-",
        ]),
      ),
    };
  }

  if (sub === "chat") {
    const botId = rest[1] ?? getStringFlag(ctx.parsed, "bot");
    const prompt = rest.slice(2).join(" ").trim() || getStringFlag(ctx.parsed, "prompt");
    if (!botId || !prompt) {
      throw new CliUsageError("Usage: silan bot chat <botId> <prompt> [--conversation <id>] [--include-archived]");
    }
    const body: Record<string, unknown> = {
      prompt,
      includeArchived: hasBoolFlag(ctx.parsed, "include-archived") || hasBoolFlag(ctx.parsed, "archived"),
    };
    const conversationId = getStringFlag(ctx.parsed, "conversation");
    const provider = getStringFlag(ctx.parsed, "provider");
    const modelId = getStringFlag(ctx.parsed, "model");
    if (conversationId) body.conversationId = conversationId;
    if (provider) body.provider = provider;
    if (modelId) body.modelId = modelId;
    const res = await client.requestJson<{
      turnId: string;
      botId: string;
      conversationId: string;
      mode: string;
      replyText: string;
      memoryCitations: Array<{ id: string; title: string }>;
    }>("POST", `/api/bots/${encodeURIComponent(botId)}/turn`, body);
    return {
      data: res,
      text: `${res.replyText}\n[bot=${res.botId} | conv=${res.conversationId} | mode=${res.mode} | citations=${res.memoryCitations.length}]\n`,
    };
  }

  throw new CliUsageError(
    "Usage: silan bot <list|create|show|archive|wake|attach|detach|members|chat> ...",
  );
}

export async function handleSpaceArchiveWake(
  ctx: CommandContext,
  action: "archive" | "wake",
  spaceIdArg?: string,
): Promise<CommandOutput> {
  const spaceId = spaceIdArg ?? getStringFlag(ctx.parsed, "space");
  if (!spaceId) throw new CliUsageError(`Usage: silan space ${action} <spaceId> [--reason <text>]`);
  const reason = getStringFlag(ctx.parsed, "reason");
  const res = await ctx.getClient().requestJson<{ space: Space }>(
    "POST",
    `/api/spaces/${encodeURIComponent(spaceId)}/${action}`,
    reason ? { reason } : {},
  );
  return {
    data: res,
    text: formatKeyValues([
      ["Space ID", res.space.id],
      ["Lifecycle", res.space.lifecycleState],
      ["Archived At", res.space.archivedAtMs ?? "-"],
    ]),
  };
}

export async function handleWorkstreamCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const sub = rest[0] ?? "list";
  const client = ctx.getClient();
  const spaceId = getStringFlag(ctx.parsed, "space") ?? (await resolveTargetSpace(ctx)).id;

  if (sub === "list" || sub === "ls") {
    const qs =
      hasBoolFlag(ctx.parsed, "archived") || hasBoolFlag(ctx.parsed, "include-archived") ? "?includeArchived=true" : "";
    const res = await client.requestJson<{ workstreams: WorkstreamBinding[] }>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/workstreams${qs}`,
    );
    return {
      data: res,
      text: formatTable(
        ["ID", "LABEL", "BOT", "CONVERSATION", "STATE"],
        res.workstreams.map((w) => [w.id, w.label, w.botId ?? "-", w.conversationId, w.lifecycleState]),
      ),
    };
  }

  if (sub === "bind" || sub === "create") {
    const label = rest[1] ?? getStringFlag(ctx.parsed, "label");
    if (!label) {
      throw new CliUsageError(
        "Usage: silan workstream bind <label> --space <id> [--bot <botId>] [--watch <glob>...] [--contract <glob>...]",
      );
    }
    const body: Record<string, unknown> = {
      label,
      watchGlobs: getMultiFlag(ctx.parsed, "watch"),
      contractGlobs: getMultiFlag(ctx.parsed, "contract"),
    };
    const botId = getStringFlag(ctx.parsed, "bot");
    const conversationId = getStringFlag(ctx.parsed, "conversation");
    const executorHint = getStringFlag(ctx.parsed, "executor");
    if (botId) body.botId = botId;
    if (conversationId) body.conversationId = conversationId;
    if (executorHint) body.executorHint = executorHint;
    const res = await client.requestJson<{ workstream: WorkstreamBinding }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/workstreams`,
      body,
    );
    return {
      data: res,
      text: formatKeyValues([
        ["Workstream ID", res.workstream.id],
        ["Space ID", res.workstream.spaceId],
        ["Bot ID", res.workstream.botId ?? "-"],
        ["Conversation", res.workstream.conversationId],
      ]),
    };
  }

  if (sub === "scan" || sub === "drift" || sub === "ack") {
    return handleWorkstreamDriftSubcommand(ctx, spaceId, sub, rest);
  }

  if (sub === "archive") {
    const bindingId = rest[1];
    if (!bindingId) throw new CliUsageError("Usage: silan workstream archive <bindingId> --space <id>");
    const res = await client.requestJson<{ workstream: WorkstreamBinding }>(
      "DELETE",
      `/api/spaces/${encodeURIComponent(spaceId)}/workstreams/${encodeURIComponent(bindingId)}`,
    );
    return { data: res, text: `Archived workstream ${res.workstream.id}\n` };
  }

  throw new CliUsageError("Usage: silan workstream <list|bind|scan|drift|ack|archive> --space <id> ...");
}
