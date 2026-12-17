import { OutputRedactor } from "../../../packages/secrets/src/index.ts";
import { CliUsageError, extractGlobalOptions, parseArgv } from "./argv.ts";
import { DaemonApiError, DaemonClient, resolveAuthToken } from "./client.ts";
import {
  handleChatCommand,
  handleDeliberationCommand,
  handleReflectCommand,
  handleSituationCommand,
  handleSynthesisCommand,
  handleTensionCommand,
} from "./commands-cognition.ts";
import {
  handleApproveOrCancel,
  handleDaemonCommand,
  handleEventsCommand,
  handleMandateCommand,
  handleSpaceCommand,
  handleStatusCommand,
  type CommandContext,
  type CommandOutput,
} from "./commands-core.ts";
import { handleMemoryCommand } from "./commands-memory.ts";
import {
  handleFileCommand,
  handleForgetCommand,
  handleSecretCommand,
  handleSpendCommand,
} from "./commands-sec-fs.ts";
import { formatJson } from "./format.ts";
import type { CliDeps, CliResult } from "./types.ts";

export * from "./argv.ts";
export * from "./client.ts";
export * from "./format.ts";
export * from "./types.ts";

const HELP_TEXT = [
  "Silan Headless CLI (v0.2)",
  "",
  "Usage: silan <command> [subcommand] [args] [global options]",
  "",
  "Commands:",
  "  daemon start --data-dir <dir> [--port <p>]   Start single-authority daemon in foreground",
  "  space list | create <name> [--mount <dir>]   Manage Spaces and mounted folders",
  "  space show <id> | mount <id> <dir>           Inspect or mount folder into a Space",
  "  status [--space <id>]                        Show daemon health, spaces, pending effects & spend",
  "  chat --space <id> <prompt> [--stream]        Run cognitive turn (light/heavy routing + flip check)",
  "  memory add|window|search|open|evidence|suppress  Unified 5-scope L0/L1/L2 white-box memory",
  "  synthesis show|create|add|revise|resume      6-section Living Synthesis (line-hash guarded)",
  "  tension list|extract|search [--cross-space]  De-nouned cross-domain TensionCard analogies",
  "  situation --space <id>                       Zero-LLM <=1.5KB SituationFrame snapshot",
  "  reflect --space <id> [--evidence <text>]     Deterministic Reflection Beat (flip -> Ring-0 epoch)",
  "  mandate list | create | flip <id>            Manage Mandates (flip advances Ring-0 epoch)",
  "  deliberation list | create | flip <id>       Manage Deliberations & flipConditions",
  "  approve <effectId> | cancel <effectId>       Authorize or cancel a Ring-0 effect",
  "  file list | read | write | dispatch          Controlled 2PC folder I/O (live Daemon or --offline)",
  "  file undo | undo-dispatch                    Encrypted pre-image conflict-safe undo",
  "  secret list | set | revoke | scan            Zero-plaintext credential vault (stdin/prompt only)",
  "  forget <compartmentId>                       Trigger Ring-0 compartment crypto-shredding",
  "  spend [--space <id>] [--day YYYY-MM-DD]      Inspect spend ledger & budget limits",
  "  events [--after <c>] [--limit <n>] [--watch] Stream or catch up daemon events (HTTP / WS)",
  "",
  "Global Options:",
  "  --url <http://127.0.0.1:4731>   Daemon base URL (or SILAN_DAEMON_URL)",
  "  --data-dir <dir>                Daemon data directory (or SILAN_DATA_DIR)",
  "  --token-file <path>             Path to 0600 auth token file (never pass tokens in argv)",
  "  --json                          Machine-readable JSON output",
  "  -h, --help                      Show this help message",
  "",
].join("\n");

/**
 * Executes a single Silan CLI invocation against a live `apps/daemon` HTTP/WS host.
 * Always scrubs loaded tokens and secret inputs via OutputRedactor before emitting stdout/stderr.
 */
export async function runCli(argv: readonly string[], deps: CliDeps = {}): Promise<CliResult> {
  const redactor = new OutputRedactor();
  let stdoutBuf = "";
  let stderrBuf = "";

  const writeOut = (chunk: string) => {
    const safe = redactor.size() > 0 ? redactor.redactText(chunk) : chunk;
    stdoutBuf += safe;
    deps.stdout?.(safe);
  };
  const writeErr = (chunk: string) => {
    const safe = redactor.size() > 0 ? redactor.redactText(chunk) : chunk;
    stderrBuf += safe;
    deps.stderr?.(safe);
  };

  try {
    const parsed = parseArgv(argv);
    const env = deps.env ?? process.env;
    const globalOpts = extractGlobalOptions(parsed, env, {
      baseUrl: deps.baseUrl ?? deps.daemon?.url,
      dataDir: deps.dataDir ?? deps.daemon?.kernel.dir,
    });

    const cmd = parsed.positionals[0];
    if (globalOpts.help || !cmd || cmd === "help") {
      const data = { help: HELP_TEXT };
      writeOut(globalOpts.json ? formatJson(data) : HELP_TEXT);
      return { exitCode: 0, stdout: stdoutBuf, stderr: stderrBuf, data };
    }

    let cachedClient: DaemonClient | null = null;
    const getClient = (): DaemonClient => {
      if (!cachedClient) {
        const token = resolveAuthToken(globalOpts, deps, redactor);
        cachedClient = new DaemonClient({
          baseUrl: globalOpts.url,
          token,
          fetchImpl: deps.fetchImpl,
          allowInsecureHttp: globalOpts.allowInsecureHttp,
        });
      }
      return cachedClient;
    };

    const ctx: CommandContext = {
      parsed,
      globalOpts,
      deps,
      redactor,
      getClient,
      emit: writeOut,
    };
    const rest = parsed.positionals.slice(1);

    let out: CommandOutput;
    switch (cmd) {
      case "daemon":
        out = await handleDaemonCommand(ctx, rest);
        break;
      case "space":
        out = await handleSpaceCommand(ctx, rest);
        break;
      case "status":
        out = await handleStatusCommand(ctx);
        break;
      case "mandate":
        out = await handleMandateCommand(ctx, rest);
        break;
      case "deliberation":
        out = await handleDeliberationCommand(ctx, rest);
        break;
      case "memory":
        out = await handleMemoryCommand(ctx, rest);
        break;
      case "synthesis":
        out = await handleSynthesisCommand(ctx, rest);
        break;
      case "tension":
        out = await handleTensionCommand(ctx, rest);
        break;
      case "situation":
        out = await handleSituationCommand(ctx);
        break;
      case "reflect":
        out = await handleReflectCommand(ctx);
        break;
      case "chat":
        out = await handleChatCommand(ctx, rest);
        break;
      case "approve":
        out = await handleApproveOrCancel(ctx, "approve", rest);
        break;
      case "cancel":
        out = await handleApproveOrCancel(ctx, "cancel", rest);
        break;
      case "effect":
        out = await handleApproveOrCancel(ctx, "effect", rest);
        break;
      case "file":
        out = await handleFileCommand(ctx, rest);
        break;
      case "secret":
        out = await handleSecretCommand(ctx, rest, redactor);
        break;
      case "forget":
        out = await handleForgetCommand(ctx, rest);
        break;
      case "spend":
        out = await handleSpendCommand(ctx);
        break;
      case "events":
        out = await handleEventsCommand(ctx);
        break;
      default:
        throw new CliUsageError(`UnknownCommand: '${cmd}' (run 'silan --help' for usage)`);
    }

    if (!out.alreadyEmitted) {
      writeOut(globalOpts.json ? formatJson(out.data) : out.text);
    }
    return { exitCode: 0, stdout: stdoutBuf, stderr: stderrBuf, data: out.data };
  } catch (err) {
    const exitCode = err instanceof CliUsageError ? err.exitCode : 1;
    const message = err instanceof Error ? err.message : String(err);
    const errorPayload =
      err instanceof DaemonApiError
        ? { error: err.bodyError, status: err.status }
        : { error: message };

    const wantsJson = argv.includes("--json");
    if (wantsJson) {
      writeErr(formatJson(errorPayload));
    } else {
      writeErr(`Error: ${message}\n`);
    }
    return { exitCode, stdout: stdoutBuf, stderr: stderrBuf, data: errorPayload };
  } finally {
    redactor.clear();
  }
}
