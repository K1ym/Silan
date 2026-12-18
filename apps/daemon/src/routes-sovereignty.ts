import type { Hono } from "hono";
import { z } from "zod";
import {
  CLIPPER_MAX_BYTES_CEILING,
  CLIPPER_MAX_REDIRECTS_CEILING,
  SpaceIdSchema,
  SupportedAudioMimeTypeSchema,
} from "../../../packages/contracts/src/index.ts";
import { AsrUnconfiguredError, AudioValidationError } from "../../../packages/ports/src/audio/index.ts";
import { ClipperFetchError, ClipperSsrfBlockedError } from "../../../packages/ports/src/clipper/index.ts";
import {
  classifyOperationAvailability,
  mapModelErrorToPlainInfo,
  probeConfiguredProviders,
} from "../../../packages/ports/src/model/index.ts";
import { PreSendSecretScanner } from "../../../packages/secrets/src/index.ts";
import {
  deriveActorId,
  isUnrestrictedHuman,
  parseJsonBody,
  resolveAuthorizedSpaceId,
} from "./route-helpers.ts";
import { deriveNoteAuthor } from "./routes-notes.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import { parseRuntimeAttachments, RuntimeAttachmentInputSchema } from "./runtime-attachments.ts";
import { buildTurnRedactor, resolveProviderApiKey, STATIC_SILAN_SYSTEM_PREFIX } from "./runtime-tools.ts";

const ClipSpaceBodySchema = z
  .object({
    url: z.string().trim().min(8).max(4096),
    maxBytes: z.number().int().min(1024).max(CLIPPER_MAX_BYTES_CEILING).optional(),
    timeoutMs: z.number().int().min(200).max(30_000).optional(),
    maxRedirects: z.number().int().min(0).max(CLIPPER_MAX_REDIRECTS_CEILING).optional(),
  })
  .strict();

const AudioMemoBodySchema = z
  .object({
    audioBase64: z.string().min(4).max(20_000_000),
    mimeType: SupportedAudioMimeTypeSchema,
    locale: z.string().trim().min(2).max(32).optional(),
    maxBytes: z.number().int().min(1024).max(25 * 1024 * 1024).optional(),
    skipHeaderMagicCheck: z.boolean().optional(),
  })
  .strict();

const QuickSummonBodySchema = z
  .object({
    mode: z.enum(["rewrite", "ask", "clip_to_space"]),
    text: z.string().trim().min(1).max(32_000),
    spaceId: SpaceIdSchema.optional(),
    title: z.string().trim().min(1).max(200).optional(),
    provider: z.string().trim().min(1).max(64).optional(),
    modelId: z.string().trim().min(1).max(128).optional(),
    locale: z.enum(["zh", "en"]).default("zh"),
  })
  .strict();

/**
 * Registers Onboarding Probe (`F-01.01`), SSRF-safe Web Clipper (`F-03.05`),
 * Pluggable Audio Memo (`F-03.02`), and Quick Summon + Graceful Degradation (`F-03.04`, `F-08.06`).
 */
export function registerSovereigntyRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  const patternOnlyScanner = new PreSendSecretScanner();

  // --- Onboarding Model Probe (F-01.01 — strictly 0 plaintext keys!) ---
  app.get("/api/onboarding/probe", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: provider onboarding probe requires human authority" }, 403);
    }
    const rawSpaceId = c.req.query("spaceId") || undefined;
    const scope = resolveAuthorizedSpaceId(auth, rawSpaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);

    const checkReachability = c.req.query("checkReachability") === "true" && isUnrestrictedHuman(auth);
    const probeProvider = c.req.query("provider")?.trim();
    const probeModelId = c.req.query("modelId")?.trim();
    const probeModels =
      checkReachability && probeProvider && probeModelId ? { [probeProvider]: probeModelId } : undefined;

    const overview = await probeConfiguredProviders({
      env: isUnrestrictedHuman(auth) ? process.env : {},
      vault: deps.vault,
      spaceId: scope.spaceId,
      includeGlobalVault: isUnrestrictedHuman(auth),
      checkReachability: Boolean(probeModels),
      modelPort: probeModels ? deps.modelPort : undefined,
      probeModels,
      redactor: deps.getRedactorForAuth(auth),
      nowMs: deps.nowMs,
    });
    return c.json(overview);
  });

  // --- Multimodal Attachment Parse Helper (F-03.01) ---
  app.post("/api/attachments/parse", async (c) => {
    const auth = c.get("auth");
    const parsed = await parseJsonBody(
      c.req.raw,
      z.object({ attachments: z.array(RuntimeAttachmentInputSchema).min(1).max(8) }).strict(),
    );
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const bundle = await parseRuntimeAttachments(parsed.data.attachments);
      const scanner = isUnrestrictedHuman(auth) ? deps.scanner : patternOnlyScanner;
      const scanRes = scanner.scan(bundle.scannableTexts.join("\n"));
      if (!scanRes.clean) {
        return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
      }
      return c.json({
        attachments: bundle.attachments,
        imageCount: bundle.images.length,
        dynamicContextBlock: bundle.dynamicContextBlock,
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "AttachmentParseFailed" }, 400);
    }
  });

  // --- SSRF-Safe Web / Article Clipper (F-03.05) ---
  app.post("/api/spaces/:spaceId/clip", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "HumanApprovalRequired: external web clipping requires a human principal" }, 403);
    }
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);

    const parsed = await parseJsonBody(c.req.raw, ClipSpaceBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    // Block secret exfiltration via outbound clipper URLs (NB-6).
    const urlScanner = isUnrestrictedHuman(auth) ? deps.scanner : patternOnlyScanner;
    const urlScan = urlScanner.scan(parsed.data.url);
    if (!urlScan.clean) {
      return c.json({ error: "SecretUrlBlocked", clean: false, findings: urlScan.findings }, 400);
    }

    try {
      const record = await deps.clipperPort.clipUrl(
        {
          url: parsed.data.url,
          spaceId: space.id,
          compartmentId: space.compartmentId,
          maxBytes: parsed.data.maxBytes,
          timeoutMs: parsed.data.timeoutMs,
          maxRedirects: parsed.data.maxRedirects,
        },
        { signal: c.req.raw.signal },
      );
      if (!record.deduplicated) {
        deps.store.emitEvent({
          type: "clip.created",
          spaceId: space.id,
          entityId: record.id,
          authorityEpoch: deps.kernel.getAuthorityEpoch(),
          payload: { contentSha256: record.contentSha256, byteLength: record.byteLength },
        });
      }
      return c.json({ clip: record }, record.deduplicated ? 200 : 201);
    } catch (err) {
      if (err instanceof ClipperSsrfBlockedError) {
        return c.json({ error: err.code, code: err.code, target: err.target, message: err.message }, 403);
      }
      if (err instanceof ClipperFetchError) {
        const status =
          err.code === "response_too_large"
            ? 413
            : err.httpStatus && err.httpStatus >= 400 && err.httpStatus < 600
              ? (err.httpStatus as 400 | 404 | 502)
              : 502;
        return c.json({ error: err.code, code: err.code, message: err.message }, status);
      }
      return c.json({ error: err instanceof Error ? err.message : "ClipFailed" }, 400);
    }
  });

  app.get("/api/spaces/:spaceId/clips", (c) => {
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!deps.store.getSpace(spaceId)) return c.json({ error: "SpaceNotFound" }, 404);
    const clips = deps.clipperPort.listClippedSources(spaceId);
    return c.json({ clips });
  });

  // --- Pluggable Voice / Meeting Memo (F-03.02) ---
  app.post("/api/spaces/:spaceId/audio/memo", async (c) => {
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!deps.store.getSpace(spaceId)) return c.json({ error: "SpaceNotFound" }, 404);

    const parsed = await parseJsonBody(c.req.raw, AudioMemoBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    try {
      const memo = await deps.audioPort.transcribeAndDistill({
        audioBase64: parsed.data.audioBase64,
        mimeType: parsed.data.mimeType,
        locale: parsed.data.locale,
        maxBytes: parsed.data.maxBytes,
        skipHeaderMagicCheck: parsed.data.skipHeaderMagicCheck,
        signal: c.req.raw.signal,
      });
      return c.json({ memo });
    } catch (err) {
      if (err instanceof AsrUnconfiguredError) {
        return c.json({ error: err.code, code: err.code, message: err.message }, 503);
      }
      if (err instanceof AudioValidationError) {
        return c.json({ error: err.code, code: err.code, message: err.message }, 400);
      }
      return c.json({ error: "audio_memo_failed", message: "Audio memo transcription failed" }, 502);
    }
  });

  // --- Quick Summon + Plain-Language Graceful Degradation (F-03.04 + F-08.06) ---
  app.post("/api/quick-summon", async (c) => {
    const auth = c.get("auth");
    const parsed = await parseJsonBody(c.req.raw, QuickSummonBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    const scope = resolveAuthorizedSpaceId(auth, body.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const effectiveSpaceId = body.spaceId ?? scope.spaceId;

    const scanner = isUnrestrictedHuman(auth) ? deps.scanner : patternOnlyScanner;
    const scanRes = scanner.scan(`${body.title ?? ""}\n${body.text}`);
    if (!scanRes.clean) {
      deps.store.emitEvent({
        type: "secret.scan_blocked",
        spaceId: effectiveSpaceId ?? null,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          source: "quick_summon",
          findingCount: scanRes.findings.length,
          kinds: scanRes.findings.map((f) => f.kind),
        },
      });
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    if (body.mode === "clip_to_space") {
      if (!effectiveSpaceId) return c.json({ error: "SpaceIdRequired: clip_to_space requires spaceId" }, 400);
      const space = deps.store.getSpace(effectiveSpaceId);
      if (!space) return c.json({ error: "SpaceNotFound" }, 404);
      const { author, actorId } = deriveNoteAuthor(auth);
      const note = deps.noteStore.createNote({
        spaceId: space.id,
        compartmentId: space.compartmentId,
        title: body.title ?? `Quick Capture (${new Date(deps.nowMs()).toISOString().slice(0, 16)})`,
        author,
        actorId,
        blocks: [{ kind: "paragraph", content: body.text, author, actorId }],
        tags: ["quick-summon"],
      });
      return c.json(
        {
          mode: body.mode,
          status: "saved_locally",
          note,
          availability: classifyOperationAvailability("note_edit", body.locale),
        },
        201,
      );
    }

    const provider = body.provider ?? deps.defaultModel?.provider;
    const modelId = body.modelId ?? deps.defaultModel?.modelId;
    const apiKey = provider ? await resolveProviderApiKey(deps, provider, effectiveSpaceId ?? null, auth) : undefined;
    const canCallModel = Boolean(provider && modelId && (deps.hasInjectedModels || apiKey));

    const localCitations =
      body.mode === "ask" && effectiveSpaceId
        ? deps.memoryStore
            .searchMemory(
              { query: body.text, limit: 4 },
              { actorId: deriveActorId(auth), spaceId: effectiveSpaceId, allowCrossSpace: false },
            )
            .map((h) => ({ id: h.entry.id, title: h.entry.title, excerpt: h.entry.evidenceQuote.slice(0, 240) }))
        : [];

    if (!canCallModel) {
      return c.json({
        mode: body.mode,
        status: "local_context_only",
        replyText:
          body.locale === "en"
            ? "No cloud model API key is configured. Local notes, memory search, and capture remain fully available."
            : "尚未配置云端模型 API Key。本地文档、记忆搜索与剪贴板归档均已就绪并可离线使用。",
        citations: localCitations,
        availability: classifyOperationAvailability("cloud_llm_turn", body.locale),
      });
    }

    const turnRedactor = buildTurnRedactor(deps.getRedactorForAuth(auth), apiKey);
    try {
      const handle = deps.modelPort.streamTurn({
        provider: provider!,
        modelId: modelId!,
        spaceId: effectiveSpaceId ?? null,
        staticSystemPrefix: STATIC_SILAN_SYSTEM_PREFIX,
        dynamicContext:
          localCitations.length > 0
            ? `Local memory context:\n${localCitations.map((c) => `- ${c.title}: ${c.excerpt}`).join("\n")}`
            : undefined,
        userText: body.mode === "rewrite" ? `Rewrite clearly and concisely:\n${body.text}` : body.text,
        explicitWeight: "lightweight",
        thinkingEffort: "off",
        maxTokens: 512,
        apiKey,
        signal: c.req.raw.signal,
      });
      const result = await handle.result();
      const safeText = turnRedactor.redactText(result.text);
      turnRedactor.clear();
      return c.json({ mode: body.mode, status: "model", replyText: safeText, citations: localCitations });
    } catch (err) {
      turnRedactor.clear();
      const errorInfo = mapModelErrorToPlainInfo(err, {
        provider,
        redactor: deps.getRedactorForAuth(auth),
        locale: body.locale,
      });
      return c.json(
        {
          mode: body.mode,
          status: "degraded",
          degraded: true,
          errorInfo,
          citations: localCitations,
          availability: classifyOperationAvailability("cloud_llm_turn", body.locale),
        },
        errorInfo.httpStatus && errorInfo.httpStatus >= 400 && errorInfo.httpStatus < 600
          ? (errorInfo.httpStatus as 400 | 401 | 402 | 403 | 404 | 429 | 502 | 503)
          : errorInfo.category === "budget_exceeded"
            ? 402
            : 503,
      );
    }
  });
}
