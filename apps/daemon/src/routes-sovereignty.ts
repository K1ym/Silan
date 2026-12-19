import type { Hono } from "hono";
import { z } from "zod";
import { detectPreferredLocale } from "../../../packages/cognition/src/index.ts";
import {
  CLIPPER_MAX_BYTES_CEILING,
  CLIPPER_MAX_REDIRECTS_CEILING,
  ModelProbeOverviewSchema,
  SpaceIdSchema,
  SupportedAudioMimeTypeSchema,
  type CustomGatewayProbeSummary,
} from "../../../packages/contracts/src/index.ts";
import { AsrUnconfiguredError, AudioValidationError } from "../../../packages/ports/src/audio/index.ts";
import { ClipperFetchError, ClipperSsrfBlockedError } from "../../../packages/ports/src/clipper/index.ts";
import {
  classifyOperationAvailability,
  DEFAULT_PROVIDER_PROBE_DESCRIPTORS,
  mapModelErrorToPlainInfo,
  probeConfiguredProviders,
  type ProviderProbeDescriptor,
} from "../../../packages/ports/src/model/index.ts";
import {
  deriveActorId,
  isUnrestrictedHuman,
  parseJsonBody,
  resolveAuthorizedSpaceId,
} from "./route-helpers.ts";
import { deriveNoteAuthor } from "./routes-notes.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import { parseRuntimeAttachments, RuntimeAttachmentInputSchema } from "./runtime-attachments.ts";
import { isSpaceCompartmentShredded } from "./runtime-basis.ts";
import { collectLiveMemoryExclusions } from "./runtime-bot-turn.ts";
import {
  buildTurnRedactor,
  canCallProviderModel,
  getScannerForAuth,
  resolveProviderApiKey,
  STATIC_SILAN_SYSTEM_PREFIX,
} from "./runtime-tools.ts";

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
    instruction: z.string().trim().min(1).max(2000).optional(),
    spaceId: SpaceIdSchema.optional(),
    title: z.string().trim().min(1).max(200).optional(),
    provider: z.string().trim().min(1).max(64).optional(),
    modelId: z.string().trim().min(1).max(128).optional(),
    locale: z.enum(["zh", "en"]).optional(),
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
  // --- Onboarding Model Probe (F-01.01 — strictly 0 plaintext keys!) ---
  app.get("/api/onboarding/probe", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: provider onboarding probe requires human authority" }, 403);
    }
    const rawSpaceId = c.req.query("spaceId") || undefined;
    const scope = resolveAuthorizedSpaceId(auth, rawSpaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);

    const unrestricted = isUnrestrictedHuman(auth);
    const checkReachability = c.req.query("checkReachability") === "true" && unrestricted;
    const probeProvider = c.req.query("provider")?.trim().toLowerCase();
    const probeModelId = c.req.query("modelId")?.trim();
    const probeModels =
      checkReachability && probeProvider && probeModelId ? { [probeProvider]: probeModelId } : undefined;

    const modelSettings = unrestricted ? deps.getRuntimeModelSettings() : null;
    let descriptors: ProviderProbeDescriptor[] | undefined;
    if (modelSettings && modelSettings.customGateways.length > 0) {
      const byProvider = new Map<string, ProviderProbeDescriptor>(
        DEFAULT_PROVIDER_PROBE_DESCRIPTORS.map((d) => [d.provider.toLowerCase(), d]),
      );
      for (const gw of modelSettings.customGateways) {
        if (!gw.enabled) continue;
        byProvider.set(gw.providerId.toLowerCase(), {
          provider: gw.providerId,
          envVars: gw.secretName ? [gw.secretName] : [],
          vaultNames: gw.secretName ? [gw.secretName] : [],
          allowKeyless: gw.secretName === null,
        });
      }
      descriptors = [...byProvider.values()];
    }

    const overview = await probeConfiguredProviders({
      env: unrestricted ? process.env : {},
      vault: deps.vault,
      spaceId: scope.spaceId,
      includeGlobalVault: unrestricted,
      descriptors,
      checkReachability: Boolean(probeModels),
      modelPort: probeModels ? deps.modelPort : undefined,
      probeModels,
      redactor: deps.getRedactorForAuth(auth),
      nowMs: deps.nowMs,
    });

    let customGateways: CustomGatewayProbeSummary[] | undefined;
    if (modelSettings) {
      const statusByProvider = new Map(overview.providers.map((p) => [p.provider.toLowerCase(), p]));
      const activeVaultNamesLower = new Set(
        deps.vault
          .listMetadata({ spaceId: scope.spaceId, includeGlobal: true, includeRevoked: false })
          .filter((s) => !s.revoked)
          .map((s) => s.name.toLowerCase()),
      );
      customGateways = modelSettings.customGateways.map((gw) => {
        const probeStatus = gw.enabled ? statusByProvider.get(gw.providerId.toLowerCase()) : undefined;
        const configured =
          gw.secretName === null
            ? true
            : Boolean(
                (gw.enabled && probeStatus?.configured) ||
                  activeVaultNamesLower.has(gw.secretName.toLowerCase()) ||
                  (process.env[gw.secretName]?.trim().length ?? 0) > 0,
              );
        return {
          id: gw.id,
          providerId: gw.providerId,
          label: gw.label,
          baseUrl: gw.baseUrl,
          secretName: gw.secretName,
          configured,
          enabled: gw.enabled,
          modelIds: gw.models.map((m) => m.id),
        };
      });
    }

    const validated = ModelProbeOverviewSchema.parse({
      ...overview,
      activeDefaultModel: deps.defaultModel ?? null,
      ...(customGateways !== undefined ? { customGateways } : {}),
    });
    return c.json(validated);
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
      const scanner = getScannerForAuth(deps, auth);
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
    const urlScanner = getScannerForAuth(deps, auth);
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
    const targetSpace = effectiveSpaceId ? deps.store.getSpace(effectiveSpaceId) : undefined;
    if (targetSpace && isSpaceCompartmentShredded(deps, targetSpace)) {
      return c.json(
        { error: `CompartmentShredded: compartment '${targetSpace.compartmentId}' was crypto-shredded` },
        410,
      );
    }

    const effectiveLocale = detectPreferredLocale(`${body.instruction ?? ""}\n${body.text}`, body.locale);
    const scanner = getScannerForAuth(deps, auth);
    const scanRes = scanner.scan(`${body.title ?? ""}\n${body.instruction ?? ""}\n${body.text}`);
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
      if (!targetSpace) return c.json({ error: "SpaceNotFound" }, 404);
      const { author, actorId } = deriveNoteAuthor(auth);
      const note = deps.noteStore.createNote({
        spaceId: targetSpace.id,
        compartmentId: targetSpace.compartmentId,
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
          availability: classifyOperationAvailability("note_edit", effectiveLocale),
        },
        201,
      );
    }

    const provider = body.provider ?? deps.defaultModel?.provider;
    const modelId = body.modelId ?? deps.defaultModel?.modelId;
    const apiKey = provider ? await resolveProviderApiKey(deps, provider, effectiveSpaceId ?? null, auth) : undefined;
    const canCallModel = canCallProviderModel(deps, provider, modelId, apiKey);

    const localCitations =
      body.mode === "ask" && effectiveSpaceId
        ? deps.memoryStore
            .searchMemory(
              { query: body.text, limit: 4 },
              {
                actorId: deriveActorId(auth),
                spaceId: effectiveSpaceId,
                allowCrossSpace: false,
                ...collectLiveMemoryExclusions(deps),
              },
            )
            .map((h) => ({ id: h.entry.id, title: h.entry.title, excerpt: h.entry.evidenceQuote.slice(0, 240) }))
        : [];

    if (!canCallModel) {
      return c.json({
        mode: body.mode,
        status: "local_context_only",
        replyText:
          effectiveLocale === "en"
            ? "No cloud model API key is configured. Local notes, memory search, and capture remain fully available."
            : "尚未配置云端模型 API Key。本地文档、记忆搜索与剪贴板归档均已就绪并可离线使用。",
        citations: localCitations,
        availability: classifyOperationAvailability("cloud_llm_turn", effectiveLocale),
      });
    }

    const buildRewritePrompt = (): string => {
      if (effectiveLocale === "zh") {
        return body.instruction
          ? `请按以下要求改写内容：\n${body.instruction}\n\n原文：\n${body.text}`
          : `请清晰、简洁地改写以下内容，保留原意：\n${body.text}`;
      }
      return body.instruction
        ? `Rewrite according to these instructions:\n${body.instruction}\n\nOriginal text:\n${body.text}`
        : `Rewrite clearly and concisely while preserving the original meaning:\n${body.text}`;
    };

    const turnRedactor = buildTurnRedactor(deps.getRedactorForAuth(auth), apiKey);
    try {
      const handle = deps.modelPort.streamTurn({
        provider: provider!,
        modelId: modelId!,
        spaceId: effectiveSpaceId ?? null,
        staticSystemPrefix: STATIC_SILAN_SYSTEM_PREFIX,
        dynamicContext:
          localCitations.length > 0
            ? `${effectiveLocale === "zh" ? "本地记忆参考" : "Local memory context"}:\n${localCitations.map((c) => `- ${c.title}: ${c.excerpt}`).join("\n")}`
            : undefined,
        userText: body.mode === "rewrite" ? buildRewritePrompt() : body.text,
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
        locale: effectiveLocale,
      });
      return c.json(
        {
          mode: body.mode,
          status: "degraded",
          degraded: true,
          errorInfo,
          citations: localCitations,
          availability: classifyOperationAvailability("cloud_llm_turn", effectiveLocale),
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
