import crypto from "node:crypto";
import {
  IsolatedOutputSeveritySchema,
  IsolatedRunOutputSchema,
  type ExecuteIsolatedRunInput,
  type IsolatedOutputItem,
  type IsolatedRunMeta,
  type IsolatedRunOutput,
  type IsolationMaskConfig,
} from "../../../packages/contracts/src/index.ts";
import {
  attenuateCap,
  capAllows,
  sha256Hex,
  type ActionDescriptor,
  type CapToken,
  type Microkernel,
} from "../../../packages/kernel/src/index.ts";
import {
  assertStaticPrefixCacheSafe,
  BudgetExceededError,
} from "../../../packages/ports/src/model/index.ts";
import { OutputRedactor, PreSendSecretScanner } from "../../../packages/secrets/src/index.ts";
import type { DaemonRouterDeps } from "./routes.ts";
import { isSpaceCompartmentShredded } from "./runtime-basis.ts";
import { buildTurnRedactor, resolveProviderApiKey } from "./runtime-tools.ts";
import { DAEMON_PORT_ID, HUMAN_PORT_ID, type DaemonAuthContext } from "./types.ts";

/** Prefix for per-run SpendTracker task IDs (`isolated_run:<runId>`); never forwarded to upstream model providers. */
export const ISOLATED_RUN_TASK_PREFIX = "isolated_run:";

/** Neutral domain-agnostic clean-room system prompt (zero timestamps, zero Space/Bot/recipe metadata). */
export const ISOLATED_CLEAN_ROOM_SYSTEM_PREFIX = [
  "You are operating inside a clean-room isolated execution context with no external memory, workspace metadata, or tools.",
  "Base your analysis strictly on the provided instruction and numbered artifacts below.",
  "Return a single valid JSON object matching this exact schema (no markdown fences, no commentary outside JSON):",
  '{"summary":"<concise overall summary>","content":"<full detailed response>","verdict":<short verdict string or null>,"items":[{"label":"<short item label>","severity":"critical|high|medium|low|info (optional)","artifactSlot":"artifact_01 (optional)","detail":"<specific finding or point>"}]}',
  "Never fabricate external context or echo raw credentials.",
].join("\n");

assertStaticPrefixCacheSafe(ISOLATED_CLEAN_ROOM_SYSTEM_PREFIX);

export interface SealedInputPayload {
  instruction: string;
  artifacts: Array<{ slot: string; content: string }>;
}

const IDENTITY_HEADER_LINE_RX =
  /^([ \t]*(?:(?:\/\/|\/\*+|#+|>)[ \t]*)?(?:[-*+][ \t]+)?)(?:\*\*|__|[*_])?(?:Author|Committer|From|Signed-off-by|Co-authored-by|Reviewed-by|Candidate|Applicant|Name)[ \t]*(?:\*\*|__|[*_])?[ \t]*:[^\n]*/gim;
const EMAIL_RX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const UNIX_ABS_PATH_RX =
  /(?<![A-Za-z0-9._-])\/(?:private\/(?:var|tmp)|mnt\/[A-Za-z]|Volumes|Users|home|root|srv|var|tmp|etc|opt)(?:\/[^\s"'`)\],;<>|{}]+)+/g;
const WIN_ABS_PATH_RX = /(?<![A-Za-z0-9._-])[A-Za-z]:(?:\\|\/)[^\s"'`)\],;<>|{}]+/g;

function escapeRegExpLiteral(lit: string): string {
  return lit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Deterministic clean-room text scrubber:
 * - Normalizes CRLF/CR -> LF
 * - Optionally masks identity headers (including Markdown bullets/quotes/headings/emphasis) & email addresses
 * - Optionally masks mounted folder literal prefixes and absolute Unix/macOS/Windows paths
 * - Applies literal case-insensitive `stripPatterns` (zero ReDoS)
 */
export function scrubIsolatedText(
  rawText: string,
  mask: IsolationMaskConfig,
  opts?: { extraPathPrefixes?: readonly string[] },
): string {
  let out = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (mask.maskIdentityHeaders !== false) {
    out = out.replace(IDENTITY_HEADER_LINE_RX, "$1[REDACTED_HEADER]");
    out = out.replace(EMAIL_RX, "[REDACTED_EMAIL]");
  }
  if (mask.maskPaths !== false) {
    if (opts?.extraPathPrefixes && opts.extraPathPrefixes.length > 0) {
      const normalizedPrefixes = [
        ...new Set(
          opts.extraPathPrefixes
            .map((p) => p.replace(/[\\/]+$/, ""))
            .filter((p) => p.length > 1 && !/^[A-Za-z]:$/.test(p)),
        ),
      ].sort((a, b) => b.length - a.length);
      for (const prefix of normalizedPrefixes) {
        out = out.replace(
          new RegExp(
            `(?<![A-Za-z0-9._-])${escapeRegExpLiteral(prefix)}(?:[\\\\/][^\\s"'\`)\\],;<>|{}]*|(?![A-Za-z0-9._-]))`,
            "g",
          ),
          "[REDACTED_PATH]",
        );
      }
    }
    out = out.replace(UNIX_ABS_PATH_RX, "[REDACTED_PATH]");
    out = out.replace(WIN_ABS_PATH_RX, "[REDACTED_PATH]");
  }
  if (mask.stripPatterns.length > 0) {
    const uniqueSorted = [...new Set(mask.stripPatterns.filter((p) => p.length > 0))].sort(
      (a, b) => b.length - a.length,
    );
    for (const lit of uniqueSorted) {
      out = out.replace(new RegExp(escapeRegExpLiteral(lit), "gi"), "[REDACTED_TERM]");
    }
  }
  return out;
}

/** Deterministic canonical JSON serializer (recursively sorted object keys) for reproducible `outputSha256`. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function buildCleanRoomUserPrompt(input: SealedInputPayload): string {
  const lines: string[] = ["# Instruction", input.instruction, "", "# Artifacts"];
  for (const art of input.artifacts) {
    lines.push(`## ${art.slot}`, art.content, "");
  }
  return lines.join("\n").trimEnd();
}

function scrubScannerPatterns(text: string, scanner: PreSendSecretScanner): string {
  const scan = scanner.scan(text);
  if (scan.clean) return text;
  let out = text;
  for (const f of [...scan.findings].sort((a, b) => b.start - a.start)) {
    out = `${out.slice(0, f.start)}[REDACTED:${f.kind}]${out.slice(f.end)}`;
  }
  return out;
}

function tryParseJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const candidates: string[] = [trimmed];
  const fenceMatch = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed);
  if (fenceMatch?.[1]) candidates.push(fenceMatch[1].trim());
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }
  for (const c of candidates) {
    try {
      const parsed = JSON.parse(c) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

function firstNonEmptyLine(text: string): string {
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (t.length > 0) return t;
  }
  return "";
}

/**
 * Redacts and normalizes raw model text into the domain-agnostic `IsolatedRunOutputSchema`.
 * Never preserves `thinking`, raw tool calls, or raw upstream errors.
 */
export function normalizeAndRedactIsolatedOutput(
  rawText: string,
  redactString: (s: string) => string,
): IsolatedRunOutput {
  const safeRaw = redactString(rawText).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const obj = tryParseJsonObject(safeRaw);

  if (!obj) {
    const trimmed = safeRaw.trim();
    const summary = (firstNonEmptyLine(trimmed) || "Clean-room execution completed").slice(0, 240);
    return IsolatedRunOutputSchema.parse({
      summary,
      content: trimmed.slice(0, 100_000),
      verdict: null,
      items: [],
    });
  }

  const rawContent =
    typeof obj.content === "string"
      ? redactString(obj.content)
      : typeof obj.summary === "string"
        ? redactString(obj.summary)
        : safeRaw.trim();
  const rawSummary =
    typeof obj.summary === "string" && obj.summary.trim().length > 0
      ? redactString(obj.summary).trim()
      : firstNonEmptyLine(rawContent) || "Clean-room execution completed";
  const rawVerdict =
    typeof obj.verdict === "string" && obj.verdict.trim().length > 0
      ? redactString(obj.verdict).trim().slice(0, 200)
      : null;

  const items: IsolatedOutputItem[] = [];
  if (Array.isArray(obj.items)) {
    for (const rawItem of obj.items.slice(0, 64)) {
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) continue;
      const rec = rawItem as Record<string, unknown>;
      const label = typeof rec.label === "string" ? redactString(rec.label).trim().slice(0, 240) : "";
      const detail = typeof rec.detail === "string" ? redactString(rec.detail).trim().slice(0, 8000) : "";
      if (!label || !detail) continue;
      const sevRes =
        typeof rec.severity === "string" ? IsolatedOutputSeveritySchema.safeParse(rec.severity.toLowerCase()) : null;
      const slot =
        typeof rec.artifactSlot === "string" && rec.artifactSlot.trim().length > 0
          ? redactString(rec.artifactSlot).trim().slice(0, 64)
          : undefined;
      items.push({
        label,
        ...(sevRes?.success ? { severity: sevRes.data } : {}),
        ...(slot ? { artifactSlot: slot } : {}),
        detail,
      });
    }
  }

  return IsolatedRunOutputSchema.parse({
    summary: rawSummary.slice(0, 4000),
    content: rawContent.slice(0, 100_000),
    verdict: rawVerdict,
    items,
  });
}

/**
 * Mints a fresh ephemeral per-run Ring-0 `CapToken` via `attenuateCap` and proves via `capAllows`
 * that ONLY `ReadPlain` on `run.inputRecordId` is authorized (NEVER `Commit`, `Propose`, `Export`,
 * or reading `manifestRecordId`). Tokens are NEVER persisted.
 */
function mintVerifiedIsolatedRunnerCap(
  kernel: Microkernel,
  run: IsolatedRunMeta,
): { cap: CapToken; readReq: ActionDescriptor } {
  const bootNow = kernel.clock.bootNowMs();
  const currentEpoch = kernel.getAuthorityEpoch();
  const ttlMs = 60_000;
  const parentCap: CapToken = {
    id: `cap_iso_parent_${crypto.randomUUID()}`,
    issuer: HUMAN_PORT_ID,
    subject: DAEMON_PORT_ID,
    compartment: run.isolatedCompartmentId,
    allowedActions: [
      { right: "ReadPlain", target: "*", purpose: "*", worldScope: "real" },
      { right: "Commit", target: "*", purpose: "*", worldScope: "real" },
    ],
    issuedEpoch: currentEpoch,
    execExpiresBootMs: bootNow + ttlMs,
    kekExpiresBootMs: bootNow + ttlMs,
    worldScope: "real",
    maxDisclosureBits: 0,
  };
  const readReq: ActionDescriptor = {
    right: "ReadPlain",
    target: run.inputRecordId,
    purpose: "isolated_clean_room",
    worldScope: "real",
  };
  const runnerCap = attenuateCap(parentCap, {
    id: `cap_iso_runner_${crypto.randomUUID()}`,
    issuer: DAEMON_PORT_ID,
    subject: `isolated_runner:${run.id}`,
    compartment: run.isolatedCompartmentId,
    allowedActions: [readReq],
    issuedEpoch: currentEpoch,
    execExpiresBootMs: bootNow + ttlMs,
    kekExpiresBootMs: bootNow + ttlMs,
    worldScope: "real",
    maxDisclosureBits: 0,
  });

  const allowedRead = capAllows(runnerCap, readReq, bootNow, currentEpoch);
  const deniedCommit = !capAllows(
    runnerCap,
    { right: "Commit", target: run.inputRecordId, purpose: "isolated_clean_room", worldScope: "real" },
    bootNow,
    currentEpoch,
  );
  const deniedPropose = !capAllows(
    runnerCap,
    { right: "Propose", target: run.inputRecordId, purpose: "isolated_clean_room", worldScope: "real" },
    bootNow,
    currentEpoch,
  );
  const deniedExport = !capAllows(
    runnerCap,
    { right: "Export", target: run.inputRecordId, purpose: "isolated_clean_room", worldScope: "real" },
    bootNow,
    currentEpoch,
  );
  const deniedManifest = !capAllows(
    runnerCap,
    { right: "ReadPlain", target: run.manifestRecordId, purpose: "isolated_clean_room", worldScope: "real" },
    bootNow,
    currentEpoch,
  );
  const metaOk =
    runnerCap.compartment === run.isolatedCompartmentId &&
    runnerCap.issuer === DAEMON_PORT_ID &&
    runnerCap.subject === `isolated_runner:${run.id}` &&
    runnerCap.parentId === parentCap.id &&
    runnerCap.maxDisclosureBits === 0 &&
    bootNow <= runnerCap.kekExpiresBootMs;

  if (!allowedRead || !deniedCommit || !deniedPropose || !deniedExport || !deniedManifest || !metaOk) {
    throw new Error("IsolatedCapabilityVerificationFailed");
  }
  return { cap: runnerCap, readReq };
}

/**
 * Structurally isolated clean-room execution boundary:
 * Receives ONLY a narrowed input-reader closure, a neutral model-call closure, and an AbortSignal.
 * NEVER receives `kernel`, `store`, `memoryStore`, `wsHub`, `spaceId`, `manifestRecordId`, `recipeTag`,
 * or any Space/Bot metadata.
 */
export interface CleanRoomExecutionDeps {
  readSealedInput: () => SealedInputPayload;
  executeModelCall: (userPrompt: string, signal: AbortSignal) => Promise<string>;
  signal: AbortSignal;
}

export async function runCleanRoomExecution(narrow: CleanRoomExecutionDeps): Promise<string> {
  if (narrow.signal.aborted) {
    throw new Error("IsolatedRunAborted");
  }
  const sealedInput = narrow.readSealedInput();
  const userPrompt = buildCleanRoomUserPrompt(sealedInput);
  if (narrow.signal.aborted) {
    throw new Error("IsolatedRunAborted");
  }
  return await narrow.executeModelCall(userPrompt, narrow.signal);
}

export type ExecuteIsolatedRunOutcome =
  | { ok: true; run: IsolatedRunMeta; output: IsolatedRunOutput }
  | { ok: false; status: 400 | 402 | 404 | 409 | 410 | 502 | 503; body: Record<string, unknown> };

function isParentCompartmentBlocked(deps: DaemonRouterDeps, run: IsolatedRunMeta): boolean {
  if (run.sourceCompartmentId) {
    if (
      deps.store.isCompartmentShredded(run.sourceCompartmentId) ||
      deps.memoryStore.isCompartmentShredded(run.sourceCompartmentId) ||
      deps.store.getPendingShredCompartment(run.sourceCompartmentId) !== null
    ) {
      return true;
    }
  }
  if (run.spaceId) {
    const parentSpace = deps.store.getSpace(run.spaceId);
    if (parentSpace && isSpaceCompartmentShredded(deps, parentSpace)) return true;
  }
  return false;
}

function isIsolatedCompartmentBlocked(deps: DaemonRouterDeps, run: IsolatedRunMeta): boolean {
  return (
    run.status === "shredded" ||
    run.status === "shred_pending" ||
    deps.store.isCompartmentShredded(run.isolatedCompartmentId) ||
    deps.store.getPendingShredCompartment(run.isolatedCompartmentId) !== null
  );
}

export async function executeIsolatedRun(
  deps: DaemonRouterDeps,
  params: { runId: string; input: ExecuteIsolatedRunInput; auth: DaemonAuthContext },
): Promise<ExecuteIsolatedRunOutcome> {
  const run = deps.store.isolated.getRun(params.runId);
  if (!run) return { ok: false, status: 404, body: { error: "IsolatedRunNotFound" } };
  if (isIsolatedCompartmentBlocked(deps, run)) {
    return { ok: false, status: 410, body: { error: "IsolatedRunShredded" } };
  }
  if (isParentCompartmentBlocked(deps, run)) {
    return { ok: false, status: 410, body: { error: "ParentCompartmentShredded" } };
  }
  if (deps.kernel.getAuthorityEpoch() !== run.authorityEpoch) {
    return { ok: false, status: 409, body: { error: "StaleAuthorityEpoch" } };
  }

  // Strictly ignore Space & Bot model overrides — ONLY explicit request override or daemon default.
  const provider = params.input.provider ?? deps.defaultModel?.provider;
  const modelId = params.input.modelId ?? deps.defaultModel?.modelId;
  if (!provider || !modelId) {
    return {
      ok: false,
      status: 400,
      body: { error: "ModelNotConfigured: specify provider and modelId or configure daemon defaultModel" },
    };
  }

  const inputState = deps.kernel.getHoldShredState(run.inputRecordId);
  const manifestState = deps.kernel.getHoldShredState(run.manifestRecordId);
  if (inputState === "Shredded" || inputState === "ShredCommitted" || manifestState === "Shredded") {
    return { ok: false, status: 410, body: { error: "IsolatedRunShredded" } };
  }
  if (inputState !== "Active" || manifestState !== "Active") {
    return { ok: false, status: 409, body: { error: "HoldRestricted: isolated input record is not active" } };
  }
  try {
    deps.kernel.getActiveKekBuffer(run.isolatedCompartmentId);
  } catch {
    return { ok: false, status: 410, body: { error: "IsolatedKeyUnavailable" } };
  }

  // Resolve provider API key strictly outside Space scope (`spaceId: null`) to prevent cross-world divergence.
  const apiKey = await resolveProviderApiKey(deps, provider, null, params.auth);
  if (!deps.hasInjectedModels && !apiKey) {
    return { ok: false, status: 503, body: { error: "ModelProviderUnavailable" } };
  }

  // Atomic CAS `created -> running`
  const cas = deps.store.isolated.tryTransitionStatus(run.id, "created", "running");
  if (!cas.transitioned) {
    const latest = deps.store.isolated.getRun(run.id);
    if (!latest || isIsolatedCompartmentBlocked(deps, latest)) {
      return { ok: false, status: 410, body: { error: "IsolatedRunShredded" } };
    }
    return { ok: false, status: 409, body: { error: `InvalidRunStateTransition: status is '${latest.status}'` } };
  }

  const runAbort = new AbortController();
  deps.activeIsolatedRunAborts.set(run.id, runAbort);
  // Space-isolated output redactor: ONLY global (`spaceId === null`) Vault secrets + current provider apiKey.
  const globalRedactor = new OutputRedactor();
  globalRedactor.replaceAll(deps.vault.exportActiveRedactionEntries({ spaceId: null }));
  const turnRedactor = buildTurnRedactor(globalRedactor, apiKey);
  const patternScanner = new PreSendSecretScanner();

  try {
    const { cap: runnerCap, readReq } = mintVerifiedIsolatedRunnerCap(deps.kernel, run);

    const readSealedInput = (): SealedInputPayload => {
      const liveBoot = deps.kernel.clock.bootNowMs();
      const liveEpoch = deps.kernel.getAuthorityEpoch();
      if (liveBoot > runnerCap.kekExpiresBootMs || !capAllows(runnerCap, readReq, liveBoot, liveEpoch)) {
        throw new Error("IsolatedCapabilityExpired");
      }
      if (deps.kernel.getHoldShredState(run.inputRecordId) !== "Active") {
        throw new Error("IsolatedInputUnavailable");
      }
      const rawJson = deps.kernel.readPlaintext(run.inputRecordId, run.isolatedCompartmentId);
      return JSON.parse(rawJson) as SealedInputPayload;
    };

    const executeModelCall = async (userPrompt: string, signal: AbortSignal): Promise<string> => {
      const handle = deps.modelPort.streamTurn({
        provider,
        modelId,
        spaceId: null,
        taskId: `${ISOLATED_RUN_TASK_PREFIX}${run.id}`,
        staticSystemPrefix: ISOLATED_CLEAN_ROOM_SYSTEM_PREFIX,
        dynamicContext: undefined,
        userText: userPrompt,
        history: [],
        tools: [],
        thinkingEffort: "off",
        maxTokens: params.input.maxTokens,
        cacheRetention: "none",
        sessionId: undefined,
        apiKey,
        signal,
      });
      const result = await handle.result();
      // Discard thinking, toolCalls, usage, and streaming deltas completely.
      return result.text;
    };

    const rawOutputText = await runCleanRoomExecution({
      readSealedInput,
      executeModelCall,
      signal: runAbort.signal,
    });

    const redactString = (s: string): string => scrubScannerPatterns(turnRedactor.redactText(s), patternScanner);
    const sanitizedOutput = normalizeAndRedactIsolatedOutput(rawOutputText, redactString);
    const canonicalOutput = canonicalJson(sanitizedOutput);
    const outputSha256 = sha256Hex(canonicalOutput);

    // Pre-seal re-verification: fail closed and discard late output with 0 writes on concurrent shred or epoch advance!
    const currentRun = deps.store.isolated.getRun(run.id);
    if (
      runAbort.signal.aborted ||
      !currentRun ||
      isIsolatedCompartmentBlocked(deps, currentRun) ||
      isParentCompartmentBlocked(deps, currentRun)
    ) {
      return { ok: false, status: 410, body: { error: "IsolatedRunShredded" } };
    }
    if (currentRun.status !== "running") {
      return { ok: false, status: 409, body: { error: "StaleRunState" } };
    }
    const postInputState = deps.kernel.getHoldShredState(run.inputRecordId);
    const postManifestState = deps.kernel.getHoldShredState(run.manifestRecordId);
    if (postInputState === "Shredded" || postManifestState === "Shredded") {
      return { ok: false, status: 410, body: { error: "IsolatedRunShredded" } };
    }
    if (postInputState !== "Active" || postManifestState !== "Active") {
      deps.store.isolated.tryTransitionStatus(run.id, "running", "created");
      return { ok: false, status: 409, body: { error: "HoldRestricted" } };
    }
    const currentEpoch = deps.kernel.getAuthorityEpoch();
    if (currentEpoch !== run.authorityEpoch) {
      deps.store.isolated.tryTransitionStatus(run.id, "running", "created");
      return { ok: false, status: 409, body: { error: "StaleAuthorityEpoch" } };
    }

    const outputRecordId = `iso_out_${run.id}`;
    deps.kernel.appendRecord({
      id: outputRecordId,
      compartment: run.isolatedCompartmentId,
      worldScope: "real",
      modality: "Is",
      provenance: "inferred",
      portId: DAEMON_PORT_ID,
      plaintext: canonicalOutput,
      sensitive: true,
      indexInFts: false,
      deps: [{ targetId: run.inputRecordId, kind: "causal" }],
    });
    deps.store.trackCompartmentRecord(run.isolatedCompartmentId, outputRecordId);

    const committed = deps.store.isolated.finalizeExecution({
      id: run.id,
      outputRecordId,
      outputSha256,
      authorityEpoch: currentEpoch,
    });
    if (!committed.transitioned || !committed.run) {
      try {
        deps.kernel.shredRecord(outputRecordId);
      } catch {
        // Best-effort cleanup if concurrent shred already removed the record/KEK
      }
      deps.store.removeCompartmentRecord(run.isolatedCompartmentId, outputRecordId);
      return { ok: false, status: 410, body: { error: "IsolatedRunShredded" } };
    }

    return { ok: true, run: committed.run, output: sanitizedOutput };
  } catch (err) {
    const latest = deps.store.isolated.getRun(run.id);
    if (runAbort.signal.aborted || !latest || isIsolatedCompartmentBlocked(deps, latest)) {
      return { ok: false, status: 410, body: { error: "IsolatedRunShredded" } };
    }
    // Roll back `running -> created` ONLY if still running (no-op if concurrently shredded).
    deps.store.isolated.tryTransitionStatus(run.id, "running", "created");

    if (err instanceof BudgetExceededError) {
      return {
        ok: false,
        status: 402,
        body: { error: "SpendBudgetExceeded", scope: err.scope },
      };
    }
    const rawMsg = err instanceof Error ? err.message : "";
    if (rawMsg.includes("ModelNotFound")) {
      return { ok: false, status: 404, body: { error: "ModelNotFound" } };
    }
    // Never echo raw upstream provider error messages or internal details.
    return { ok: false, status: 502, body: { error: "IsolatedExecutionFailed" } };
  } finally {
    deps.activeIsolatedRunAborts.delete(run.id);
    turnRedactor.clear();
    globalRedactor.clear();
  }
}
