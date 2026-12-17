import type { MappedModelError, ModelErrorCategory } from "../../../contracts/src/v03-sovereignty.ts";
import { MappedModelErrorSchema } from "../../../contracts/src/v03-sovereignty.ts";
import type { OutputRedactor } from "../../../secrets/src/index.ts";
import { PreSendSecretScanner } from "../../../secrets/src/index.ts";
import { BudgetExceededError } from "./spend-tracker.ts";

export interface MapModelErrorOptions {
  provider?: string;
  redactor?: OutputRedactor;
  fallbackProviders?: readonly string[];
  locale?: "zh" | "en";
}

export type LocalOrCloudOperation =
  | "note_read"
  | "note_edit"
  | "folder_read"
  | "folder_write"
  | "memory_search"
  | "memory_write"
  | "commitment_update"
  | "local_search"
  | "backup_export"
  | "open_export"
  | "cloud_llm_turn"
  | "web_clip"
  | "cloud_asr"
  | "remote_model_probe";

export interface OperationAvailability {
  operation: LocalOrCloudOperation;
  availableOffline: boolean;
  canQueueForReconnect: boolean;
  plainReason: string;
}

const OFFLINE_CAPABLE_OPS = new Set<LocalOrCloudOperation>([
  "note_read",
  "note_edit",
  "folder_read",
  "folder_write",
  "memory_search",
  "memory_write",
  "commitment_update",
  "local_search",
  "backup_export",
  "open_export",
]);

const QUEUEABLE_CLOUD_OPS = new Set<LocalOrCloudOperation>(["web_clip", "cloud_asr"]);

const FALLBACK_SCANNER = new PreSendSecretScanner();

interface ExtractedErrorSignals {
  status?: number;
  code?: string;
  retryAfterMs?: number;
  sanitizedMessage: string;
  name: string;
}

function sanitizeRawString(raw: string, redactor?: OutputRedactor): string {
  let text = redactor ? redactor.redactText(raw) : raw;
  const scan = FALLBACK_SCANNER.scan(text);
  if (!scan.clean) {
    // Replace matched secret spans right-to-left so offsets stay valid.
    const sorted = [...scan.findings].sort((a, b) => b.start - a.start);
    for (const f of sorted) {
      text = `${text.slice(0, f.start)}[REDACTED:${f.kind}]${text.slice(f.end)}`;
    }
  }
  return text;
}

function parseRetryAfterHeader(val: unknown): number | undefined {
  if (typeof val === "number" && Number.isFinite(val) && val >= 0) {
    return val > 10_000 ? Math.min(3_600_000, Math.floor(val)) : Math.floor(val * 1000);
  }
  if (typeof val !== "string") return undefined;
  const trimmed = val.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return Math.min(3_600_000, Math.max(0, Math.ceil(Number(trimmed) * 1000)));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(3_600_000, Math.max(0, dateMs - Date.now()));
  }
  return undefined;
}

function extractRetryAfterFromObject(obj: Record<string, unknown>): number | undefined {
  if (typeof obj.retryAfterMs === "number" && Number.isFinite(obj.retryAfterMs) && obj.retryAfterMs >= 0) {
    return Math.min(3_600_000, Math.floor(obj.retryAfterMs));
  }
  if (obj.retryAfter !== undefined) {
    return parseRetryAfterHeader(obj.retryAfter);
  }
  const headers = obj.headers;
  if (headers && typeof headers === "object") {
    if ("get" in headers && typeof (headers as { get?: unknown }).get === "function") {
      const hVal = (headers as { get(k: string): string | null }).get("retry-after");
      if (hVal) return parseRetryAfterHeader(hVal);
    } else {
      const rec = headers as Record<string, unknown>;
      for (const [k, v] of Object.entries(rec)) {
        if (k.toLowerCase() === "retry-after") return parseRetryAfterHeader(v);
      }
    }
  }
  return undefined;
}

function extractSignals(err: unknown, redactor?: OutputRedactor): ExtractedErrorSignals {
  if (typeof err === "string") {
    return { sanitizedMessage: sanitizeRawString(err, redactor), name: "Error" };
  }
  if (!err || typeof err !== "object") {
    return { sanitizedMessage: "", name: "Error" };
  }
  const rec = err as Record<string, unknown>;
  const cause = rec.cause && typeof rec.cause === "object" ? (rec.cause as Record<string, unknown>) : undefined;

  const rawStatus = rec.status ?? rec.statusCode ?? cause?.status ?? cause?.statusCode;
  let status =
    typeof rawStatus === "number" && Number.isInteger(rawStatus) && rawStatus >= 100 && rawStatus <= 599
      ? rawStatus
      : undefined;

  const rawCode = typeof rec.code === "string" ? rec.code : typeof cause?.code === "string" ? cause.code : undefined;
  const name = typeof rec.name === "string" ? rec.name : "Error";
  const rawMessage =
    typeof rec.message === "string"
      ? rec.message
      : typeof cause?.message === "string"
        ? cause.message
        : "";
  const sanitizedMessage = sanitizeRawString(rawMessage, redactor);

  if (status === undefined) {
    const m = /\b(?:http\s*|status(?:\s*code)?[:=\s]+)(401|403|404|408|429|500|502|503|504|529)\b/i.exec(
      sanitizedMessage,
    );
    if (m) status = Number(m[1]);
  }

  let retryAfterMs = extractRetryAfterFromObject(rec) ?? (cause ? extractRetryAfterFromObject(cause) : undefined);
  if (retryAfterMs === undefined) {
    const mSec = /retry[- ]after[:=\s]+(\d+(?:\.\d+)?)\s*(?:s|sec|seconds?)?/i.exec(sanitizedMessage);
    if (mSec) retryAfterMs = Math.min(3_600_000, Math.ceil(Number(mSec[1]) * 1000));
  }

  return { status, code: rawCode, retryAfterMs, sanitizedMessage, name };
}

function filterFallbackProviders(
  provider: string | undefined,
  fallbacks: readonly string[] | undefined,
): string[] {
  if (!fallbacks || fallbacks.length === 0) return [];
  const current = provider?.trim().toLowerCase();
  const out: string[] = [];
  for (const fb of fallbacks) {
    const clean = fb.trim();
    if (!clean) continue;
    if (current && clean.toLowerCase() === current) continue;
    if (!out.includes(clean)) out.push(clean);
    if (out.length >= 8) break;
  }
  return out;
}

function formatProviderLabel(provider: string | undefined, locale: "zh" | "en"): string {
  const clean = provider?.trim().replace(/[^A-Za-z0-9._-]/g, "");
  if (clean && clean.length > 0 && clean.length <= 48) return clean;
  return locale === "en" ? "the model provider" : "当前模型服务";
}

function classifySignals(
  err: unknown,
  signals: ExtractedErrorSignals,
): { category: ModelErrorCategory; code: string; httpStatus?: number } {
  if (err instanceof BudgetExceededError || /\bSpendBudgetExceeded\b/i.test(signals.sanitizedMessage)) {
    return { category: "budget_exceeded", code: "budget_exceeded" };
  }

  const msg = signals.sanitizedMessage;
  const codeUpper = (signals.code ?? "").toUpperCase();

  if (
    signals.name === "AbortError" ||
    codeUpper === "ABORT_ERR" ||
    /\b(?:RequestAborted|StreamAbandonedByCaller|aborted)\b/i.test(msg)
  ) {
    if (/\b(?:ProbeTimeout|timeout|timed out)\b/i.test(msg)) {
      return { category: "timeout", code: "request_timeout", httpStatus: signals.status };
    }
    return { category: "aborted", code: "request_aborted" };
  }

  if (
    signals.status === 401 ||
    /\b(?:401|unauthorized|invalid[_ ]api[_ ]key|incorrect api key|authentication[_ ]error)\b/i.test(msg)
  ) {
    return { category: "auth_invalid", code: "http_401_auth_invalid", httpStatus: 401 };
  }

  if (
    signals.status === 403 ||
    /\b(?:403|forbidden|permission[_ ]denied|access[_ ]denied|billing[_ ]not[_ ]active|insufficient[_ ]permissions)\b/i.test(
      msg,
    )
  ) {
    return { category: "permission_denied", code: "http_403_permission_denied", httpStatus: 403 };
  }

  if (
    signals.status === 429 ||
    /\b(?:429|rate[_ ]limit|too many requests|quota[_ ]exceeded|insufficient_quota|tokens per min)\b/i.test(msg)
  ) {
    return { category: "rate_limited", code: "http_429_rate_limited", httpStatus: 429 };
  }

  if (
    signals.status === 408 ||
    codeUpper === "ETIMEDOUT" ||
    codeUpper === "UND_ERR_CONNECT_TIMEOUT" ||
    codeUpper === "UND_ERR_HEADERS_TIMEOUT" ||
    codeUpper === "UND_ERR_BODY_TIMEOUT" ||
    signals.name === "TimeoutError" ||
    /\b(?:ProbeTimeout|timed out|timeout)\b/i.test(msg)
  ) {
    return { category: "timeout", code: "request_timeout", httpStatus: signals.status };
  }

  if (
    codeUpper === "ENOTFOUND" ||
    codeUpper === "EAI_AGAIN" ||
    codeUpper === "ECONNREFUSED" ||
    codeUpper === "ECONNRESET" ||
    codeUpper === "ENETUNREACH" ||
    codeUpper === "EHOSTUNREACH" ||
    codeUpper === "ECONNABORTED" ||
    /\b(?:fetch failed|network error|offline|socket hang up|ENOTFOUND|ECONNREFUSED|ENETUNREACH)\b/i.test(msg)
  ) {
    return { category: "network_offline", code: codeUpper || "network_offline" };
  }

  if (
    (signals.status !== undefined && signals.status >= 500 && signals.status <= 599) ||
    /\b(?:500|502|503|504|529|internal server error|bad gateway|service unavailable|overloaded)\b/i.test(msg)
  ) {
    return {
      category: "provider_outage",
      code: signals.status ? `http_${signals.status}_outage` : "provider_outage",
      httpStatus: signals.status,
    };
  }

  if (
    /\b(?:context_length_exceeded|maximum context length|prompt is too long|token limit|too many tokens)\b/i.test(msg)
  ) {
    return { category: "context_too_long", code: "context_too_long", httpStatus: signals.status };
  }

  if (signals.status === 404 || /\b(?:ModelNotFound|model_not_found|does not exist)\b/i.test(msg)) {
    return { category: "model_not_found", code: "model_not_found", httpStatus: 404 };
  }

  return { category: "unknown", code: "model_request_failed", httpStatus: signals.status };
}

/**
 * Maps provider/transport/budget errors into structured, plain-language guidance
 * with ZERO stack trace leakage and ZERO raw API key echo.
 */
export function mapModelErrorToPlainInfo(
  err: unknown,
  opts: MapModelErrorOptions = {},
): MappedModelError {
  const locale = opts.locale ?? "zh";
  const signals = extractSignals(err, opts.redactor);
  const { category, code, httpStatus } = classifySignals(err, signals);
  const providerLabel = formatProviderLabel(opts.provider, locale);
  const recommendedFallbackProviders = filterFallbackProviders(opts.provider, opts.fallbackProviders);
  const retrySecHint =
    signals.retryAfterMs !== undefined && signals.retryAfterMs > 0
      ? Math.max(1, Math.ceil(signals.retryAfterMs / 1000))
      : undefined;

  const isEn = locale === "en";
  let retryable = false;
  let suggestFallbackProvider = false;
  let plainTitle = "";
  let plainMessage = "";
  let suggestedActions: string[] = [];

  switch (category) {
    case "auth_invalid":
      retryable = false;
      suggestFallbackProvider = true;
      plainTitle = isEn ? "API key rejected" : "模型密钥无效或已过期";
      plainMessage = isEn
        ? `${providerLabel} rejected the configured API key. Local notes, files, and memory remain available.`
        : `${providerLabel} 拒绝了当前配置的密钥（401）。你的本地文档、文件与记忆不受影响，仍可正常读写。`;
      suggestedActions = isEn
        ? [
            "Open Settings -> Credentials to verify or rotate this API key.",
            "Switch to another configured backup model provider to continue immediately.",
          ]
        : [
            "前往设置或凭据安全箱检查并更新该服务的 API Key。",
            "先切换到其他已配置的备用模型继续当前任务。",
          ];
      break;

    case "permission_denied":
      retryable = false;
      suggestFallbackProvider = true;
      plainTitle = isEn ? "Model access denied" : "当前账号无权访问该模型";
      plainMessage = isEn
        ? `${providerLabel} denied access (403). Check billing status, model entitlement, or region restrictions.`
        : `${providerLabel} 拒绝了此次访问（403），通常是余额不足、模型未开通权限或地区限制。`;
      suggestedActions = isEn
        ? [
            "Check account billing or model permissions on the provider console.",
            "Switch to a backup model provider or another enabled model.",
          ]
        : [
            "检查该模型平台账号的账单余额、模型权限或地区设置。",
            "切换到备用模型服务或其他已开通模型。",
          ];
      break;

    case "rate_limited":
      retryable = true;
      suggestFallbackProvider = true;
      plainTitle = isEn ? "Provider rate limit reached" : "模型服务触发限流";
      plainMessage = isEn
        ? `${providerLabel} temporarily rate-limited requests${retrySecHint ? ` (retry in ~${retrySecHint}s)` : ""}. You can retry shortly or switch to a backup provider.`
        : `${providerLabel} 暂时触发频率或配额限制（429）${retrySecHint ? `，建议约 ${retrySecHint} 秒后重试` : ""}，也可以直接切换到备用模型继续。`;
      suggestedActions = isEn
        ? [
            retrySecHint ? `Wait ~${retrySecHint}s and retry automatically.` : "Wait a moment and retry.",
            "Switch to a configured backup model provider.",
          ]
        : [
            retrySecHint ? `等待约 ${retrySecHint} 秒后重试。` : "稍等片刻后重试。",
            "切换到其他已配置的备用模型服务。",
          ];
      break;

    case "provider_outage":
      retryable = true;
      suggestFallbackProvider = true;
      plainTitle = isEn ? "Model service temporarily unavailable" : "模型服务暂时不可用";
      plainMessage = isEn
        ? `${providerLabel} returned a server error${httpStatus ? ` (${httpStatus})` : ""}. Your local work is safe; retry later or switch to a backup provider.`
        : `${providerLabel} 服务端出现临时故障${httpStatus ? `（${httpStatus}）` : ""}。本地数据完全安全，可稍后重试或切到备用模型。`;
      suggestedActions = isEn
        ? ["Retry the request in a few seconds.", "Switch to a healthy backup model provider."]
        : ["稍等几秒后重试。", "切换到其他可用的备用模型服务。"];
      break;

    case "network_offline":
      retryable = true;
      suggestFallbackProvider = false;
      plainTitle = isEn ? "Offline or network unreachable" : "当前处于离线或无法连接网络";
      plainMessage = isEn
        ? `Cannot reach ${providerLabel}. Silan remains in local-first mode: you can keep reading and editing notes, mounted folders, commitments, and local memory.`
        : `暂时无法连接到 ${providerLabel}。Silan 已保持本地优先模式：你仍可正常读写活文档、本地文件夹、承诺账本与本地记忆，联网后即可继续云端对话。`;
      suggestedActions = isEn
        ? [
            "Continue working locally on notes, folders, and local search.",
            "Check network or proxy connectivity and retry cloud turns once back online.",
          ]
        : [
            "继续在本地编辑笔记、整理文件夹或搜索记忆。",
            "检查网络或代理连接，恢复后重试云端请求。",
          ];
      break;

    case "timeout":
      retryable = true;
      suggestFallbackProvider = true;
      plainTitle = isEn ? "Model request timed out" : "模型响应超时";
      plainMessage = isEn
        ? `${providerLabel} took too long to respond. Retry or switch to a faster model.`
        : `${providerLabel} 长时间未响应。可以直接重试，或切换到响应更快的备用模型。`;
      suggestedActions = isEn
        ? ["Retry the request.", "Switch to a faster or backup model."]
        : ["重试本次请求。", "切换到速度更快的备用模型。"];
      break;

    case "budget_exceeded":
      retryable = false;
      suggestFallbackProvider = false;
      plainTitle = isEn ? "Spending cap reached" : "已达到你设定的费用上限";
      plainMessage = isEn
        ? err instanceof BudgetExceededError
          ? `Your ${err.scope} spending cap ($${err.limitUsd.toFixed(2)}) has been reached. Cloud model calls are paused to protect your budget; local work remains available.`
          : "Your configured spending limit has been reached. Cloud model calls are paused; local work remains available."
        : err instanceof BudgetExceededError
          ? `已触及你设置的${err.scope === "daily" ? "每日" : "单任务"}预算红线（$${err.limitUsd.toFixed(2)}），已自动熔断云端调用以防超支；本地操作照常可用。`
          : "已达到你设置的模型费用上限，云端调用已暂停，本地功能照常可用。";
      suggestedActions = isEn
        ? [
            "Review spend ledger or raise the budget cap in Settings.",
            "Continue local editing, search, and backup tasks at zero model cost.",
          ]
        : [
            "在费用账本中查看明细，或按需调高每日/单任务预算上限。",
            "继续在本地处理文档、搜索与备份（0 模型费用）。",
          ];
      break;

    case "context_too_long":
      retryable = false;
      suggestFallbackProvider = true;
      plainTitle = isEn ? "Input exceeds model context window" : "本次输入超出模型上下文长度";
      plainMessage = isEn
        ? `The prompt and attachments exceed ${providerLabel}'s context limit. Start a fresh turn from Living Synthesis or switch to a larger-context model.`
        : `当前对话与附件总长度超出了 ${providerLabel} 的上下文窗口。建议清窗借助 Living Synthesis 接力，或切换更大上下文窗口的模型。`;
      suggestedActions = isEn
        ? ["Start a fresh turn (Living Synthesis preserves key facts).", "Switch to a model with a larger context window."]
        : ["清空当前窗口并由 Living Synthesis 无损接力。", "切换到上下文窗口更大的模型。"];
      break;

    case "model_not_found":
      retryable = false;
      suggestFallbackProvider = true;
      plainTitle = isEn ? "Configured model not found" : "未找到指定的模型名称";
      plainMessage = isEn
        ? `The selected model was not found on ${providerLabel}. Verify the model ID in settings or choose another configured model.`
        : `${providerLabel} 上未找到当前配置的模型 ID，请检查模型配置或切换到其他可用模型。`;
      suggestedActions = isEn
        ? ["Check the configured model ID in Settings.", "Pick another verified model provider."]
        : ["在设置中核对模型 ID 是否拼写正确。", "切换到其他已验证的模型服务。"];
      break;

    case "aborted":
      retryable = true;
      suggestFallbackProvider = false;
      plainTitle = isEn ? "Request cancelled" : "请求已取消";
      plainMessage = isEn
        ? "This model request was cancelled before completion."
        : "本次模型请求在完成前已被取消，未造成数据损坏。";
      suggestedActions = isEn ? ["Send again if you still need a response."] : ["如需继续，重新发送即可。"];
      break;

    default:
      retryable = true;
      suggestFallbackProvider = true;
      plainTitle = isEn ? "Model request failed" : "模型调用未能完成";
      plainMessage = isEn
        ? `Could not complete the request with ${providerLabel}. Your local data is safe; try again or switch to a backup provider.`
        : `调用 ${providerLabel} 时遇到异常，本次请求未完成。本地数据不受影响，可稍后重试或切换备用模型。`;
      suggestedActions = isEn
        ? ["Retry the request.", "Switch to a backup model provider if the issue persists."]
        : ["稍后重试本次请求。", "如果持续失败，切换到其他备用模型服务。"];
      break;
  }

  const safeCode = (code.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 64) || "model_request_failed");
  return MappedModelErrorSchema.parse({
    category,
    code: safeCode,
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    retryable,
    ...(signals.retryAfterMs !== undefined ? { retryAfterMs: signals.retryAfterMs } : {}),
    suggestFallbackProvider,
    recommendedFallbackProviders,
    localWorkAvailable: true,
    plainTitle,
    plainMessage,
    suggestedActions,
  });
}

/**
 * Classifies whether a user operation works fully offline (local-first) vs requires network/cloud.
 */
export function classifyOperationAvailability(
  operation: LocalOrCloudOperation,
  locale: "zh" | "en" = "zh",
): OperationAvailability {
  if (OFFLINE_CAPABLE_OPS.has(operation)) {
    return {
      operation,
      availableOffline: true,
      canQueueForReconnect: false,
      plainReason:
        locale === "en"
          ? "Runs 100% locally on your device; fully usable while offline."
          : "完全在本地运行，断网时照常可读写。",
    };
  }
  const canQueue = QUEUEABLE_CLOUD_OPS.has(operation);
  return {
    operation,
    availableOffline: false,
    canQueueForReconnect: canQueue,
    plainReason:
      locale === "en"
        ? canQueue
          ? "Requires network access; can be queued locally and processed once reconnected."
          : "Requires an active connection to your configured cloud model provider."
        : canQueue
          ? "需要网络连接；可先在本地排队，恢复联网后自动处理。"
          : "需要连接已配置的云端模型服务，恢复联网后即可继续。",
  };
}
