import type {
  IsolatedRunManifest,
  IsolatedRunMeta,
  IsolatedRunOutput,
} from "../../../packages/contracts/src/index.ts";
import {
  CliUsageError,
  getMultiFlag,
  getStringFlag,
  hasBoolFlag,
  parseIntFlag,
} from "./argv.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";
import { formatKeyValues, formatTable } from "./format.ts";

function formatOutputSummary(output: IsolatedRunOutput | null): string {
  if (!output) return "(not yet executed)";
  const lines = [
    `Summary: ${output.summary}`,
    `Verdict: ${output.verdict ?? "-"}`,
    `Items: ${output.items.length}`,
  ];
  for (const item of output.items) {
    const sev = item.severity ? `[${item.severity}] ` : "";
    const slot = item.artifactSlot ? ` (${item.artifactSlot})` : "";
    lines.push(`  - ${sev}${item.label}${slot}: ${item.detail}`);
  }
  return lines.join("\n");
}

export async function handleIsolateCommand(
  ctx: CommandContext,
  rest: readonly string[],
): Promise<CommandOutput> {
  const sub = rest[0] ?? "list";
  const client = ctx.getClient();

  if (sub === "create") {
    const instruction = getStringFlag(ctx.parsed, "instruction");
    if (!instruction) {
      throw new CliUsageError(
        "Usage: silan isolate create [--space <id>] --instruction <text> [--recipe <slug>] [--subject <label>] [--file <path>...] [--text <t>...] [--strip <term>...] [--no-mask-paths] [--no-mask-identity] [--no-seal-before-reveal] [--retain-input --retain-until <ms>]",
      );
    }
    const files = getMultiFlag(ctx.parsed, "file");
    const texts = getMultiFlag(ctx.parsed, "text");
    const artifacts: Array<{ path?: string; content?: string }> = [
      ...files.map((p) => ({ path: p })),
      ...texts.map((t) => ({ content: t })),
    ];
    if (artifacts.length === 0) {
      throw new CliUsageError("MissingArtifacts: supply at least one --file <path> or --text <content>");
    }

    const spaceId = getStringFlag(ctx.parsed, "space");
    const recipeTag = getStringFlag(ctx.parsed, "recipe");
    const subjectLabel = getStringFlag(ctx.parsed, "subject");
    const stripPatterns = getMultiFlag(ctx.parsed, "strip");
    const noMaskPaths = hasBoolFlag(ctx.parsed, "no-mask-paths");
    const noMaskIdentity = hasBoolFlag(ctx.parsed, "no-mask-identity");
    const noSealBeforeReveal = hasBoolFlag(ctx.parsed, "no-seal-before-reveal");
    const retainInputOnReveal = hasBoolFlag(ctx.parsed, "retain-input");
    const retainUntilMs = parseIntFlag(ctx.parsed, "retain-until");

    const body: Record<string, unknown> = {
      instruction,
      artifacts,
    };
    if (spaceId) body.spaceId = spaceId;
    if (recipeTag) body.recipeTag = recipeTag;
    if (subjectLabel) body.subjectLabel = subjectLabel;
    if (stripPatterns.length > 0 || noMaskPaths || noMaskIdentity || noSealBeforeReveal) {
      body.mask = {
        maskPaths: !noMaskPaths,
        maskIdentityHeaders: !noMaskIdentity,
        stripPatterns,
        sealBeforeReveal: !noSealBeforeReveal,
      };
    }
    if (retainInputOnReveal) body.retainInputOnReveal = true;
    if (retainUntilMs !== undefined) body.retainUntilMs = retainUntilMs;

    const res = await client.requestJson<{ run: IsolatedRunMeta }>("POST", "/api/isolated-runs", body);
    const r = res.run;
    return {
      data: res,
      text: formatKeyValues([
        ["Run ID", r.id],
        ["Status", r.status],
        ["Space ID", r.spaceId ?? "-"],
        ["Compartment", r.isolatedCompartmentId],
        ["Recipe Tag", r.recipeTag ?? "-"],
        ["Retain On Reveal", r.retainInputOnReveal],
      ]),
    };
  }

  if (sub === "list" || sub === "ls") {
    const spaceId = getStringFlag(ctx.parsed, "space");
    const qs = spaceId ? `?spaceId=${encodeURIComponent(spaceId)}` : "";
    const res = await client.requestJson<{ runs: IsolatedRunMeta[] }>("GET", `/api/isolated-runs${qs}`);
    return {
      data: res,
      text: formatTable(
        ["ID", "STATUS", "SPACE", "RECIPE", "SHA256"],
        res.runs.map((r) => [
          r.id,
          r.status,
          r.spaceId ?? "-",
          r.recipeTag ?? "-",
          r.outputSha256 ? r.outputSha256.slice(0, 12) : "-",
        ]),
      ),
    };
  }

  if (sub === "show" || sub === "get") {
    const runId = rest[1];
    if (!runId) throw new CliUsageError("Usage: silan isolate show <runId>");
    const res = await client.requestJson<{ run: IsolatedRunMeta; output: IsolatedRunOutput | null }>(
      "GET",
      `/api/isolated-runs/${encodeURIComponent(runId)}`,
    );
    const r = res.run;
    return {
      data: res,
      text:
        formatKeyValues([
          ["Run ID", r.id],
          ["Status", r.status],
          ["Space ID", r.spaceId ?? "-"],
          ["Compartment", r.isolatedCompartmentId],
          ["Output SHA256", r.outputSha256 ?? "-"],
          ["Input Shredded", r.inputShredded],
          ["Manifest Shredded", r.manifestShredded],
        ]) + `\n${formatOutputSummary(res.output)}\n`,
    };
  }

  if (sub === "run" || sub === "execute") {
    const runId = rest[1];
    if (!runId) {
      throw new CliUsageError("Usage: silan isolate run <runId> [--provider <p>] [--model <m>] [--max-tokens <n>]");
    }
    const body: Record<string, unknown> = {};
    const provider = getStringFlag(ctx.parsed, "provider");
    const modelId = getStringFlag(ctx.parsed, "model");
    const maxTokens = parseIntFlag(ctx.parsed, "max-tokens");
    if (provider) body.provider = provider;
    if (modelId) body.modelId = modelId;
    if (maxTokens !== undefined) body.maxTokens = maxTokens;

    const res = await client.requestJson<{
      run: IsolatedRunMeta;
      output: IsolatedRunOutput;
      manifest?: IsolatedRunManifest;
      inputShredded?: boolean;
      manifestShredded?: boolean;
    }>("POST", `/api/isolated-runs/${encodeURIComponent(runId)}/execute`, body);
    const kv: Array<[string, string | number | boolean]> = [
      ["Run ID", res.run.id],
      ["Status", res.run.status],
      ["Output SHA256", res.run.outputSha256 ?? "-"],
    ];
    if (res.manifest) {
      kv.push(["Subject", res.manifest.subjectLabel ?? "-"]);
      kv.push(["Input Shredded", res.inputShredded ?? res.run.inputShredded]);
      kv.push(["Manifest Shredded", res.manifestShredded ?? res.run.manifestShredded]);
    }
    return {
      data: res,
      text: formatKeyValues(kv) + `\n${formatOutputSummary(res.output)}\n`,
    };
  }

  if (sub === "reveal") {
    const runId = rest[1];
    if (!runId) throw new CliUsageError("Usage: silan isolate reveal <runId>");
    const res = await client.requestJson<{
      run: IsolatedRunMeta;
      output: IsolatedRunOutput;
      manifest: IsolatedRunManifest;
      inputShredded: boolean;
      manifestShredded: boolean;
    }>("POST", `/api/isolated-runs/${encodeURIComponent(runId)}/reveal`, {});
    return {
      data: res,
      text:
        formatKeyValues([
          ["Run ID", res.run.id],
          ["Status", res.run.status],
          ["Subject", res.manifest.subjectLabel ?? "-"],
          ["Input Shredded", res.inputShredded],
          ["Manifest Shredded", res.manifestShredded],
          ["Output SHA256", res.run.outputSha256 ?? "-"],
        ]) + `\n${formatOutputSummary(res.output)}\n`,
    };
  }

  if (sub === "shred") {
    const runId = rest[1];
    if (!runId) throw new CliUsageError("Usage: silan isolate shred <runId>");
    const res = await client.requestJson<{
      status: "Shredded" | "ShredPending";
      runId: string;
      isolatedCompartmentId: string;
      shreddedRecordIds: string[];
      pendingHoldRecordIds: string[];
      kekDestroyed: boolean;
    }>("POST", `/api/isolated-runs/${encodeURIComponent(runId)}/shred`, {});
    return {
      data: res,
      text: formatKeyValues([
        ["Run ID", res.runId],
        ["Status", res.status],
        ["Compartment", res.isolatedCompartmentId],
        ["KEK Destroyed", res.kekDestroyed],
        ["Shredded Records", res.shreddedRecordIds.length],
        ["Pending Holds", res.pendingHoldRecordIds.length],
      ]),
    };
  }

  throw new CliUsageError("Usage: silan isolate <create|list|show|run|reveal|shred> ...");
}
