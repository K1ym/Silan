import { OutputRedactor } from "../../../packages/secrets/src/index.ts";
import { CliUsageError, extractGlobalOptions, parseArgv } from "./argv.ts";
import { DaemonApiError, DaemonClient, resolveAuthToken } from "./client.ts";
import { handleBotCommand, handleWorkstreamCommand } from "./commands-bots.ts";
import { handleIsolateCommand } from "./commands-isolated.ts";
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
  handleBriefCommand,
  handleDecideCommand,
  handleGetCommand,
  handleRememberCommand,
} from "./commands-relay.ts";
import {
  handleFileCommand,
  handleForgetCommand,
  handleSecretCommand,
  handleSpendCommand,
} from "./commands-sec-fs.ts";
import {
  handleCommitCommand,
  handleIcebreakCommand,
  handleNoteCommand,
  handlePlaybookCommand,
  handleReflectDigestCommand,
  handleSearchCommand,
} from "./commands-v03-cognition.ts";
import { handleMarginCommand, handlePrefCommand } from "./commands-v03-extra.ts";
import {
  handleAuditCommand,
  handleBackupCommand,
  handleClipCommand,
  handleOpenExportCommand,
  handlePairCommand,
  handleProbeCommand,
  handleRevokeDeviceCommand,
} from "./commands-v03-sovereignty.ts";
import { formatJson } from "./format.ts";
import type { CliDeps, CliResult } from "./types.ts";

export * from "./argv.ts";
export * from "./client.ts";
export * from "./format.ts";
export * from "./types.ts";

const HELP_TEXT = [
  "Silan Headless CLI (v0.4.0-waveB)",
  "",
  "Usage: silan <command> [subcommand] [args] [global options]",
  "",
  "Commands:",
  "  bot list|create|show|archive|wake|attach|detach|members|chat  First-class Bots & 1v1 direct chat",
  "  isolate create|list|show|run|reveal|shred                     Kernel-backed clean-room isolated context runs",
  "  workstream list|bind|scan|drift|ack|archive --space <id>    Engine-layer workstreams & deterministic contract drift (--verify-hint)",
  "  brief <space> [--workstream <id>] [--scan] [--verify-hint <text>] [--since <c>] [--cursor-file <p>] [--save-cursor]  Deterministic brief & drift alerts",
  "  get <deliberation|memory|note|commitment|mandate> <id> [--section <s>]  On-demand pull of exact record",
  "  decide --space <id> --question <q> --chosen <o> --rationale <r> --flip <c>  Submit ruling with flipConditions >= 1",
  "  remember [--space <id>] [--bot <id>] --title <t> --content <c> --evidence <q>  Submit evidence-backed memory (all 5 scopes)",
  "  daemon start --data-dir <dir> [--port <p>] [--web-dist <dir>] [--public-origin <url>] [--trusted-proxy <ip>]  Start single-authority daemon",
  "  probe [--space <id>]                         Probe configured providers (0 plaintext keys)",
  "  pair [--ime] [--origin <url>] [--scope <s>]  Issue narrow-scope silan-ime M5 QR pairing URL",
  "  space list | create <name> [--mount <dir>]   Manage Spaces and mounted folders",
  "  space show <id> | mount <id> <dir>           Inspect or mount folder into a Space",
  "  status [--space <id>]                        Show daemon health, spaces, pending effects & spend",
  "  note list|create|get|edit|sections|export-md|import-md  Canonical block-based Living Notes",
  "  search <query> [--space <id>] [--cross-space] Global Cmd+K search across notes/memory/commitments/deliberations",
  "  commit create|list|update|surfacing          Bidirectional Commitment Ledger & surfacing gate",
  "  chat --space <id> <prompt> [--stream] [--attach <f>] Run cognitive turn (multimodal + light/heavy routing)",
  "  memory add|window|search|open|evidence|suppress|consolidate|conflicts  Unified 5-scope memory & consolidation",
  "  margin list|trigger|accept|dismiss|ignore    Quiet read-only margin notes",
  "  pref sample|choose --space <id>              Single-dimension preference calibration samples",
  "  synthesis show|create|add|revise|resume      6-section Living Synthesis (line-hash guarded)",
  "  tension list|extract|search [--cross-space]  De-nouned cross-domain TensionCard analogies",
  "  situation --space <id>                       Zero-LLM <=1.5KB SituationFrame snapshot",
  "  reflect [--space <id>] | reflect digest [--window weekly|project]  Reflection Beat & Periodic Digest",
  "  icebreak --space <id> [--save]               Minute-1 messy folder bootstrap proposal",
  "  playbook list | run --space <id>             Run built-in playbooks (deep-read-recalc-v1)",
  "  clip <url> --space <id> | clip list          SSRF-safe web/article clipper",
  "  backup export|restore [--stdin]              Encrypted scrypt+AES-GCM backup (passphrase via env/stdin)",
  "  open-export --out <dir>                      Lossless open Markdown + JSON export (0 secrets)",
  "  audit [--limit <n>]                          Privacy Control Center white-box audit snapshot",
  "  revoke-device <deviceId> [--shred]           Instantly revoke paired silan-ime M5 device",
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
      case "bot":
        out = await handleBotCommand(ctx, rest);
        break;
      case "isolate":
        out = await handleIsolateCommand(ctx, rest);
        break;
      case "workstream":
        out = await handleWorkstreamCommand(ctx, rest);
        break;
      case "brief":
        out = await handleBriefCommand(ctx, rest);
        break;
      case "get":
        out = await handleGetCommand(ctx, rest);
        break;
      case "decide":
        out = await handleDecideCommand(ctx);
        break;
      case "remember":
        out = await handleRememberCommand(ctx);
        break;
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
        out =
          rest[0] === "digest" || parsed.flags.has("window")
            ? await handleReflectDigestCommand(ctx)
            : await handleReflectCommand(ctx);
        break;
      case "probe":
        out = await handleProbeCommand(ctx);
        break;
      case "pair":
        out = await handlePairCommand(ctx);
        break;
      case "note":
        out = await handleNoteCommand(ctx, rest);
        break;
      case "search":
        out = await handleSearchCommand(ctx, rest);
        break;
      case "commit":
        out = await handleCommitCommand(ctx, rest);
        break;
      case "margin":
        out = await handleMarginCommand(ctx, rest);
        break;
      case "pref":
        out = await handlePrefCommand(ctx, rest);
        break;
      case "icebreak":
        out = await handleIcebreakCommand(ctx);
        break;
      case "playbook":
        out = await handlePlaybookCommand(ctx, rest);
        break;
      case "clip":
        out = await handleClipCommand(ctx, rest);
        break;
      case "backup":
        out = await handleBackupCommand(ctx, rest);
        break;
      case "open-export":
      case "export":
        out = await handleOpenExportCommand(ctx, rest);
        break;
      case "audit":
        out = await handleAuditCommand(ctx);
        break;
      case "revoke-device":
        out = await handleRevokeDeviceCommand(ctx, rest);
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
