import type { Hono } from "hono";
import {
  RuntimeModelSettingsSchema,
  type ModelGatewayConfig,
  type RuntimeModelSettings,
} from "../../../packages/contracts/src/index.ts";
import { GatewayUrlBlockedError, validateGatewayBaseUrl } from "../../../packages/ports/src/model/index.ts";
import { isUnrestrictedHuman, parseJsonBody } from "./route-helpers.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import {
  collectBuiltinProviderIds,
  readRuntimeModelSettings,
  writeRuntimeModelSettings,
} from "./store-settings.ts";

/**
 * Registers human-gated runtime model & multi-gateway settings routes
 * (`GET /api/settings/model`, `PUT /api/settings/model`).
 */
export function registerSettingsRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  app.get("/api/settings/model", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: reading runtime model settings requires unrestricted human authority" },
        403,
      );
    }
    const settings = readRuntimeModelSettings(deps.store.getDatabase());
    return c.json({
      settings,
      activeDefaultModel: deps.defaultModel ?? null,
    });
  });

  app.put("/api/settings/model", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: updating runtime model settings requires unrestricted human authority" },
        403,
      );
    }
    const parsed = await parseJsonBody(c.req.raw, RuntimeModelSettingsSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    if ((body.defaultProvider !== null) !== (body.defaultModelId !== null)) {
      return c.json(
        { error: "ValidationError: defaultProvider and defaultModelId must both be set or both be null" },
        400,
      );
    }

    const seenIds = new Set<string>();
    const seenProviders = new Set<string>();
    const builtinProviders = collectBuiltinProviderIds(deps.modelPort);
    const normalizedGateways: ModelGatewayConfig[] = [];
    const daemonPort = deps.getDaemonPort();

    for (const gw of body.customGateways) {
      if (seenIds.has(gw.id)) {
        return c.json({ error: `DuplicateGatewayId: gateway id '${gw.id}' is duplicated` }, 400);
      }
      seenIds.add(gw.id);

      const lowerProvider = gw.providerId.toLowerCase();
      if (builtinProviders.has(lowerProvider)) {
        return c.json(
          {
            error: "BuiltinProviderCollision",
            message: `Custom gateway providerId '${gw.providerId}' collides with built-in provider '${lowerProvider}'`,
          },
          400,
        );
      }
      if (seenProviders.has(lowerProvider)) {
        return c.json({ error: `DuplicateGatewayProviderId: providerId '${gw.providerId}' is duplicated` }, 400);
      }
      seenProviders.add(lowerProvider);

      let normalizedUrl: string;
      try {
        normalizedUrl = validateGatewayBaseUrl(gw.baseUrl, {
          daemonHost: deps.daemonHost,
          daemonPort,
        });
      } catch (err) {
        if (err instanceof GatewayUrlBlockedError) {
          return c.json({ error: err.message, code: err.code }, 400);
        }
        return c.json({ error: err instanceof Error ? err.message : "InvalidGatewayBaseUrl" }, 400);
      }

      normalizedGateways.push({
        ...gw,
        baseUrl: normalizedUrl,
      });
    }

    const normalized: RuntimeModelSettings = {
      defaultProvider: body.defaultProvider,
      defaultModelId: body.defaultModelId,
      customGateways: normalizedGateways,
    };

    const saved = writeRuntimeModelSettings(deps.store.getDatabase(), normalized);
    deps.modelPort.syncOpenAiCompatibleGateways(saved.customGateways);
    deps.defaultModel =
      saved.defaultProvider && saved.defaultModelId
        ? { provider: saved.defaultProvider, modelId: saved.defaultModelId }
        : deps.initialDefaultModel;

    // Security invariant: NEVER include secret values in daemon_events payload!
    deps.store.emitEvent({
      type: "settings.model_updated",
      spaceId: null,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: {
        defaultProvider: saved.defaultProvider,
        defaultModelId: saved.defaultModelId,
        customGatewayCount: saved.customGateways.length,
        enabledGatewayProviders: saved.customGateways.filter((g) => g.enabled).map((g) => g.providerId),
      },
    });

    return c.json({
      settings: saved,
      activeDefaultModel: deps.defaultModel ?? null,
    });
  });
}
