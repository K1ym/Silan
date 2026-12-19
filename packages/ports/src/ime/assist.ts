import type {
  ImeAssistRequest,
  ImeAssistSseEvent,
  ImeAssistTask,
  ImeCitation,
  ImeHealthResponse,
} from "../../../contracts/src/index.ts";
import {
  ImeAssistRequestSchema,
  ImeAssistSseEventSchema,
  ImeHealthResponseSchema,
} from "../../../contracts/src/index.ts";
import type { MemoryProjectionStore } from "../../../memory/src/index.ts";
import {
  getPatternOnlySecretScanner,
  scrubSecretPatterns,
  type OutputRedactor,
  type PreSendSecretScanner,
} from "../../../secrets/src/index.ts";
import { mapModelErrorToPlainInfo } from "../model/error-mapping.ts";
import type { ModelPort } from "../model/model-port.ts";
import type { ImeAuthContext, ImeMemoryLookup, ImeMemoryLookupHit } from "./types.ts";

export const ASK_SILAN_MEMORY_TIMEOUT_MS = 30;
export const COMPLETE_MEMORY_TIMEOUT_MS = 20;

const SENSITIVE_MEMORY_TAGS = new Set([
  "sensitive",
  "secret",
  "secrets",
  "password",
  "credential",
  "credentials",
  "private_key",
  "otp",
  "pin",
  "bank",
  "payment",
]);

/** Full PEM private key block matcher (also redacts truncated/unterminated PEM blocks to end-of-buffer). */
const PEM_PRIVATE_KEY_BLOCK_RX =
  /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----|$)/g;

/** Covers EVERY detector prefix in PreSendSecretScanner so streaming chunk splits can never bypass redaction. */
const STREAM_SECRET_TRIGGER_RX =
  /(?:-----BEGIN|github_pat_|gh[pousr]_|sk-|sk_live_|rk_live_|AKIA|ASIA|AIza|xox[baprs]-|(?:https?|ftp|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|ssh):\/\/)/i;

const TOKEN_TERMINATOR_RX = /[\s"'`<>()[\]{},;]/;
const MAX_TRIGGER_HOLD_BYTES = 16_384;

const DEFAULT_SCANNER = getPatternOnlySecretScanner();

const TASK_SYSTEM_PREFIXES: Readonly<Record<ImeAssistTask, string>> = {
  rewrite:
    "You are Silan IME assistant. Rewrite the user's text cleanly for clarity and natural tone matching the target app and locale. Return ONLY the rewritten text with no meta commentary.",
  complete:
    "You are Silan IME assistant. Complete the user's partial input concisely and naturally matching the user's style and locale. Return ONLY the continuation text.",
  ask_silan:
    "You are Silan IME assistant. Answer the user's inline question concisely using only verified memory context when provided. Never fabricate citations or reveal secrets.",
  voice_polish:
    "You are Silan IME assistant. Polish raw voice dictation into clean written text by removing spoken fillers while preserving exact facts, names, numbers, and intent. Return ONLY the polished text.",
};

const TASK_DEFAULT_MAX_TOKENS: Readonly<Record<ImeAssistTask, number>> = {
  rewrite: 512,
  complete: 160,
  ask_silan: 640,
  voice_polish: 512,
};

export interface ImeModelRouteConfig {
  readonly provider: string;
  readonly modelId: string;
  readonly apiKey?: string;
}

export interface StreamImeAssistParams {
  auth: ImeAuthContext;
  request: unknown;
  /** Injected ModelPort — zero hardcoded models. */
  modelPort: Pick<ModelPort, "streamTurn">;
  /** User-configured model route; if missing, honestly emits model_unconfigured error. */
  modelRoute?: ImeModelRouteConfig | null;
  memoryLookup?: ImeMemoryLookup;
  redactor?: OutputRedactor;
  scanner?: PreSendSecretScanner;
  signal?: AbortSignal;
  /** Override memory lookup timeouts for deterministic testing (defaults: 30ms ask_silan, 20ms complete). */
  askSilanMemoryTimeoutMs?: number;
  completeMemoryTimeoutMs?: number;
}

/** Builds strict GET /api/ime/health response from authenticated DPoP IME context. */
export function buildImeHealthResponse(
  auth: ImeAuthContext,
  nowMs: () => number = () => Date.now(),
): ImeHealthResponse {
  return ImeHealthResponseSchema.parse({
    ok: true,
    protocolVersion: "ime-m5",
    scopes: [...auth.scopes],
    authorityEpoch: auth.authorityEpoch,
    serverTimeMs: nowMs(),
  });
}

/** Formats a validated ImeAssistSseEvent as an HTTP Server-Sent Events frame. */
export function formatImeSseEvent(ev: ImeAssistSseEvent): string {
  const validated = ImeAssistSseEventSchema.parse(ev);
  return `event: ${validated.event}\ndata: ${JSON.stringify(validated)}\n\n`;
}

/**
 * Redacts full PEM private key blocks, known Vault secrets (via OutputRedactor),
 * and pattern-matched credentials (via PreSendSecretScanner) so sensitive material
 * can never leak over IME SSE.
 */
export function sanitizeImeOutputText(
  text: string,
  redactor?: OutputRedactor,
  scanner: PreSendSecretScanner = DEFAULT_SCANNER,
): string {
  if (!text) return text;
  let out = text.replace(PEM_PRIVATE_KEY_BLOCK_RX, "[REDACTED:pem_private_key]");
  if (redactor) out = redactor.redactText(out);
  return scrubSecretPatterns(out, scanner, { preferSecretName: true });
}

function adjustCutOutOfRedactionMarker(text: string, cut: number): number {
  if (cut <= 0) return 0;
  const openBracket = text.lastIndexOf("[REDACTED:", cut);
  if (openBracket !== -1) {
    const closeBracket = text.indexOf("]", openBracket);
    if (closeBracket === -1 || closeBracket >= cut) {
      return openBracket;
    }
  }
  return cut;
}

/**
 * Chunk-boundary-safe streaming sanitizer combining PEM block holdback, OutputRedactor,
 * and PreSendSecretScanner.
 * - Clean text streams promptly with a minimal prefix lookback window.
 * - Any potential secret trigger holds from trigger start until token termination (or PEM END),
 *   preventing split-chunk leaks for Stripe keys, GitHub PATs, PEM bodies, and long credentialed URLs.
 */
export function createImeStreamingSanitizer(
  redactor?: OutputRedactor,
  scanner: PreSendSecretScanner = DEFAULT_SCANNER,
): { push(chunk: string): string; flush(): string } {
  let buf = "";
  let inPemBlock = false;
  const baseHoldBack = Math.max(redactor?.maxPatternLength() ?? 0, 16);

  return {
    push(chunk: string): string {
      if (!chunk) return "";
      buf += chunk;

      // If a PEM header has opened, hold everything from -----BEGIN until -----END arrives (or flush).
      if (inPemBlock || buf.includes("-----BEGIN")) {
        inPemBlock = true;
        const beginIdx = buf.indexOf("-----BEGIN");
        const endMatch = /-----END (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/.exec(
          beginIdx >= 0 ? buf.slice(beginIdx) : buf,
        );
        if (!endMatch) {
          // Safely emit only verified prefix strictly before -----BEGIN (leaving baseHoldBack margin)
          if (beginIdx > baseHoldBack) {
            const safePrefix = sanitizeImeOutputText(buf.slice(0, beginIdx), redactor, scanner);
            buf = buf.slice(beginIdx);
            return safePrefix;
          }
          // Bound memory on pathological unterminated PEM spam while NEVER emitting body bytes
          if (buf.length > MAX_TRIGGER_HOLD_BYTES && beginIdx >= 0) {
            const safePrefix = sanitizeImeOutputText(buf.slice(0, beginIdx), redactor, scanner);
            buf = "-----BEGIN PRIVATE KEY-----\n";
            return `${safePrefix}[REDACTED:pem_private_key]`;
          }
          return "";
        }
        // Complete PEM block received: redact entire block and resume normal scanning
        inPemBlock = false;
        buf = buf.replace(PEM_PRIVATE_KEY_BLOCK_RX, "[REDACTED:pem_private_key]");
      }

      // Check for any non-PEM secret trigger prefix
      const trig = STREAM_SECRET_TRIGGER_RX.exec(buf);
      if (trig && trig.index !== undefined) {
        const trigStart = trig.index;
        const afterTrig = buf.slice(trigStart);
        const termIdx = afterTrig.search(TOKEN_TERMINATOR_RX);
        if (termIdx === -1 && afterTrig.length < MAX_TRIGGER_HOLD_BYTES) {
          // Token still streaming: emit safe prefix before trigger (if outside vault redactor overlap)
          const safeBefore = adjustCutOutOfRedactionMarker(buf, Math.max(0, trigStart - baseHoldBack));
          if (safeBefore <= 0) return "";
          const emitted = sanitizeImeOutputText(buf.slice(0, safeBefore), redactor, scanner);
          buf = buf.slice(safeBefore);
          return emitted;
        }
        // Token terminated (or hit safety bound): redact complete token right now!
        const tokenEnd = termIdx === -1 ? buf.length : trigStart + termIdx + 1;
        const prefixSanitized = sanitizeImeOutputText(buf.slice(0, tokenEnd), redactor, scanner);
        const rest = buf.slice(tokenEnd);
        buf = prefixSanitized + rest;
        // Re-check if another unterminated trigger starts in `rest`
        const nextTrig = STREAM_SECRET_TRIGGER_RX.exec(buf);
        if (nextTrig && nextTrig.index !== undefined) {
          const safeCut = adjustCutOutOfRedactionMarker(buf, Math.max(0, nextTrig.index - baseHoldBack));
          if (safeCut <= 0) return "";
          const emitted = sanitizeImeOutputText(buf.slice(0, safeCut), redactor, scanner);
          buf = buf.slice(safeCut);
          return emitted;
        }
      }

      if (buf.length <= baseHoldBack) return "";
      const sanitized = sanitizeImeOutputText(buf, redactor, scanner);
      if (sanitized.length <= baseHoldBack) {
        buf = sanitized;
        return "";
      }
      const safeCut = adjustCutOutOfRedactionMarker(sanitized, sanitized.length - baseHoldBack);
      if (safeCut <= 0) {
        buf = sanitized;
        return "";
      }
      const emitted = sanitized.slice(0, safeCut);
      buf = sanitized.slice(safeCut);
      return emitted;
    },
    flush(): string {
      inPemBlock = false;
      if (!buf) return "";
      const out = sanitizeImeOutputText(buf, redactor, scanner);
      buf = "";
      return out;
    },
  };
}

/**
 * Wraps MemoryProjectionStore in a strictly read-only, single-space/global IME memory adapter
 * that automatically excludes sensitive-tagged, venting-scope, suppressed, and secret-bearing memories.
 * Note: SQLite FTS5 lookups run synchronously on local disk (typically < 2ms); async lookups
 * are additionally bounded by the hard 30ms/20ms timeout race in `streamImeAssist`.
 */
export function createMemoryStoreImeLookup(
  memoryStore: MemoryProjectionStore,
  opts?: {
    scanner?: PreSendSecretScanner;
    allowedSpaceIds?: readonly string[];
    getExclusions?: () => { excludedCompartmentIds?: readonly string[]; excludedBotIds?: readonly string[] };
  },
): ImeMemoryLookup {
  const scanner = opts?.scanner ?? DEFAULT_SCANNER;
  const allowedSet = opts?.allowedSpaceIds ? new Set(opts.allowedSpaceIds) : null;
  return {
    search({ query, spaceId, actorId, limit }): ImeMemoryLookupHit[] {
      const requestedSpace = spaceId ?? null;
      if (requestedSpace !== null && allowedSet && !allowedSet.has(requestedSpace)) {
        return [];
      }
      const exclusions = opts?.getExclusions?.();
      const exclFields = {
        ...(exclusions?.excludedCompartmentIds ? { excludedCompartmentIds: exclusions.excludedCompartmentIds } : {}),
        ...(exclusions?.excludedBotIds ? { excludedBotIds: exclusions.excludedBotIds } : {}),
      };
      // Always log IME queries with caller spaceId=null so space-scoped reads are audited as crossSpace=true.
      const hits = memoryStore.searchMemory(
        { query, limit: Math.min(8, Math.max(1, limit)) },
        requestedSpace !== null
          ? {
              actorId,
              spaceId: null,
              allowCrossSpace: true,
              targetSpaceIds: [requestedSpace],
              ...exclFields,
            }
          : {
              actorId,
              spaceId: null,
              allowCrossSpace: false,
              ...exclFields,
            },
      );
      const safeHits: ImeMemoryLookupHit[] = [];
      for (const hit of hits) {
        const entry = hit.entry;
        if (entry.worldScope === "venting") continue;
        if (entry.tags.some((t) => SENSITIVE_MEMORY_TAGS.has(t.toLowerCase()))) continue;
        if (!scanner.scan(entry.content).clean || !scanner.scan(entry.evidenceQuote).clean) continue;
        safeHits.push({
          title: entry.title,
          content: entry.content,
          citation: {
            memoryId: entry.id,
            scope: entry.scope,
            excerpt: (entry.evidenceQuote || entry.content).slice(0, 500),
          },
        });
      }
      return safeHits;
    },
  };
}

async function runBoundedMemoryLookup(params: {
  lookup: ImeMemoryLookup | undefined;
  query: string;
  spaceId?: string;
  actorId: string;
  timeoutMs: number;
  limit: number;
  parentSignal?: AbortSignal;
}): Promise<ImeMemoryLookupHit[]> {
  if (!params.lookup || params.timeoutMs <= 0 || params.parentSignal?.aborted) return [];

  const lookupAbort = new AbortController();
  const onParentAbort = () => lookupAbort.abort(params.parentSignal?.reason ?? new Error("RequestAborted"));
  params.parentSignal?.addEventListener("abort", onParentAbort, { once: true });

  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      lookupAbort.abort(new Error("ImeMemoryLookupTimeout"));
      resolve(null);
    }, params.timeoutMs);
  });

  const searchPromise = Promise.resolve()
    .then(() =>
      params.lookup!.search({
        query: params.query,
        spaceId: params.spaceId ?? null,
        actorId: params.actorId,
        limit: params.limit,
        signal: lookupAbort.signal,
      }),
    )
    .catch(() => [] as ImeMemoryLookupHit[]);

  try {
    const winner = await Promise.race([searchPromise, timeoutPromise]);
    return winner === null ? [] : winner.slice(0, params.limit);
  } finally {
    if (timer) clearTimeout(timer);
    params.parentSignal?.removeEventListener("abort", onParentAbort);
  }
}

function buildDynamicTurnContext(req: ImeAssistRequest, memoryHits: readonly ImeMemoryLookupHit[]): string | undefined {
  const parts: string[] = [];
  if (req.appPackage) parts.push(`Target app: ${req.appPackage}`);
  if (req.locale) parts.push(`Locale: ${req.locale}`);
  if (req.selectedText) parts.push(`Selected text:\n${req.selectedText}`);
  if (memoryHits.length > 0) {
    const lines = memoryHits.map(
      (h, idx) => `[${idx + 1}] (${h.citation.memoryId}/${h.citation.scope}) ${h.title}: ${h.content.slice(0, 320)}`,
    );
    parts.push(`Verified read-only memory snippets:\n${lines.join("\n")}`);
  }
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}

/**
 * Streams semantic SSE events for POST /api/ime/assist across all 4 M5 tasks:
 * `rewrite | complete | ask_silan | voice_polish`.
 */
export async function* streamImeAssist(
  params: StreamImeAssistParams,
): AsyncGenerator<ImeAssistSseEvent> {
  if (!params.auth.scopes.includes("ime:assist")) {
    yield ImeAssistSseEventSchema.parse({
      event: "error",
      code: "insufficient_scope",
      message: "Device lacks required scope 'ime:assist'",
    });
    return;
  }

  const parsedReq = ImeAssistRequestSchema.safeParse(params.request);
  if (!parsedReq.success) {
    yield ImeAssistSseEventSchema.parse({
      event: "error",
      code: "invalid_request",
      message: "IME assist request failed schema validation",
    });
    return;
  }
  const req = parsedReq.data;

  if (req.spaceId && !params.auth.allowedSpaceIds.includes(req.spaceId)) {
    yield ImeAssistSseEventSchema.parse({
      event: "error",
      code: "space_not_authorized",
      message: "IME device is not authorized to access the requested space",
    });
    return;
  }

  if (!params.modelRoute || !params.modelRoute.provider.trim() || !params.modelRoute.modelId.trim()) {
    yield ImeAssistSseEventSchema.parse({
      event: "error",
      code: "model_unconfigured",
      message: "No model provider is configured yet. Configure a model in Silan settings first.",
    });
    return;
  }

  if (params.signal?.aborted) {
    yield ImeAssistSseEventSchema.parse({
      event: "error",
      code: "aborted",
      message: "Request was cancelled before model dispatch",
    });
    return;
  }

  const scanner = params.scanner ?? DEFAULT_SCANNER;
  const actorId = `ime:${params.auth.deviceId}`;

  let memoryHits: ImeMemoryLookupHit[] = [];
  if (req.task === "ask_silan" || req.task === "complete") {
    const budgetMs =
      req.task === "ask_silan"
        ? (params.askSilanMemoryTimeoutMs ?? ASK_SILAN_MEMORY_TIMEOUT_MS)
        : (params.completeMemoryTimeoutMs ?? COMPLETE_MEMORY_TIMEOUT_MS);
    memoryHits = await runBoundedMemoryLookup({
      lookup: params.memoryLookup,
      query: req.inputText,
      spaceId: req.spaceId,
      actorId,
      timeoutMs: budgetMs,
      limit: req.task === "ask_silan" ? 4 : 2,
      parentSignal: params.signal,
    });
  }

  if (params.signal?.aborted) {
    yield ImeAssistSseEventSchema.parse({
      event: "error",
      code: "aborted",
      message: "Request was cancelled before upstream stream started",
    });
    return;
  }

  const safeCitations: ImeCitation[] = memoryHits.map((h) => ({
    memoryId: h.citation.memoryId,
    scope: h.citation.scope,
    excerpt: sanitizeImeOutputText(h.citation.excerpt, params.redactor, scanner).slice(0, 500),
  }));

  const dynamicContext = buildDynamicTurnContext(req, memoryHits);
  const streamSanitizer = createImeStreamingSanitizer(params.redactor, scanner);
  let accumulatedEmitted = "";

  try {
    const handle = params.modelPort.streamTurn({
      provider: params.modelRoute.provider,
      modelId: params.modelRoute.modelId,
      apiKey: params.modelRoute.apiKey,
      spaceId: req.spaceId ?? null,
      staticSystemPrefix: TASK_SYSTEM_PREFIXES[req.task],
      dynamicContext,
      userText: req.inputText,
      explicitWeight: "lightweight",
      thinkingEffort: "off",
      maxTokens: req.maxOutputTokens ?? TASK_DEFAULT_MAX_TOKENS[req.task],
      signal: params.signal,
    });

    for await (const ev of handle.events) {
      if (params.signal?.aborted) {
        yield ImeAssistSseEventSchema.parse({
          event: "error",
          code: "aborted",
          message: "IME assist stream cancelled by client",
        });
        return;
      }

      if (ev.type === "text_delta") {
        const safeDelta = streamSanitizer.push(ev.delta);
        if (safeDelta.length > 0) {
          accumulatedEmitted += safeDelta;
          yield ImeAssistSseEventSchema.parse({ event: "delta", text: safeDelta });
        }
      } else if (ev.type === "done") {
        const tail = streamSanitizer.flush();
        if (tail.length > 0) {
          accumulatedEmitted += tail;
          yield ImeAssistSseEventSchema.parse({ event: "delta", text: tail });
        }
        const finalSafeText = sanitizeImeOutputText(
          accumulatedEmitted || ev.result.text,
          params.redactor,
          scanner,
        );
        yield ImeAssistSseEventSchema.parse({
          event: "done",
          fullText: finalSafeText,
          citations: safeCitations,
        });
        return;
      } else if (ev.type === "error") {
        const mapped = mapModelErrorToPlainInfo(new Error(ev.errorMessage), {
          provider: params.modelRoute.provider,
          redactor: params.redactor,
          locale: req.locale?.toLowerCase().startsWith("en") ? "en" : "zh",
        });
        yield ImeAssistSseEventSchema.parse({
          event: "error",
          code: mapped.code,
          message: mapped.plainMessage.slice(0, 500),
        });
        return;
      }
    }
  } catch (err) {
    const mapped = mapModelErrorToPlainInfo(err, {
      provider: params.modelRoute.provider,
      redactor: params.redactor,
      locale: req.locale?.toLowerCase().startsWith("en") ? "en" : "zh",
    });
    yield ImeAssistSseEventSchema.parse({
      event: "error",
      code: mapped.code,
      message: mapped.plainMessage.slice(0, 500),
    });
  }
}
