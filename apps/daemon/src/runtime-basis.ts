import { z } from "zod";
import {
  CompartmentIdSchema,
  IdSchema,
  SpaceIdSchema,
  ThinkingEffortSchema,
  TurnWeightSchema,
  type Bot,
  type Space,
} from "../../../packages/contracts/src/index.ts";
import type { DaemonRouterDeps } from "./routes.ts";
import { RuntimeAttachmentInputSchema } from "./runtime-attachments.ts";

export const SignalBodySchema = z
  .object({
    id: IdSchema.optional(),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
    spaceId: SpaceIdSchema,
    kind: z.enum(["user_message", "evidence_observation", "file_change", "commitment_update", "approval_event", "timer_tick"]),
    source: z.string().trim().min(1).max(128).optional(),
    payloadText: z.string().max(16_000),
    isEvidence: z.boolean().optional(),
  })
  .strict();

export const ReflectBodySchema = z
  .object({
    spaceId: SpaceIdSchema,
    evidence: z
      .array(
        z
          .object({
            id: IdSchema.optional(),
            source: z.string().trim().min(1).max(128).optional(),
            text: z.string().trim().min(1).max(8000),
          })
          .strict(),
      )
      .max(32)
      .optional(),
    dueSoonWindowMs: z.number().int().nonnegative().max(30 * 86_400_000).optional(),
  })
  .strict();

export const RuntimeTurnBodySchema = z
  .object({
    spaceId: SpaceIdSchema,
    conversationId: IdSchema.optional(),
    prompt: z.string().trim().min(1).max(200_000),
    explicitWeight: TurnWeightSchema.optional(),
    provider: z.string().trim().min(1).max(64).optional(),
    modelId: z.string().trim().min(1).max(128).optional(),
    thinkingEffort: ThinkingEffortSchema.optional(),
    maxTokens: z.number().int().min(16).max(32_000).optional(),
    contextWindowTokens: z.number().int().min(1000).max(10_000_000).default(128_000),
    includeTensions: z.boolean().optional(),
    runReflect: z.boolean().default(true),
    stream: z.boolean().default(false),
    taskId: IdSchema.optional(),
    hasAttachments: z.boolean().default(false),
    attachments: z.array(RuntimeAttachmentInputSchema).max(8).optional(),
    targetBotId: IdSchema.optional(),
    allowCrossSpace: z.boolean().default(false),
    includeArchived: z.boolean().default(false),
    disclosedMemoryIds: z.array(IdSchema).max(32).optional(),
    disclosedCompartmentIds: z.array(CompartmentIdSchema).max(16).optional(),
    locale: z.enum(["zh", "en"]).default("zh"),
  })
  .strict();

export interface RunBasisSnapshot {
  spaceId: string;
  compartmentId: string;
  authorityEpoch: number;
  compartmentGeneration: number;
  deliberationVersions: Record<string, string>;
  mandateVersions: Record<string, string>;
  botId?: string;
  botCompartmentId?: string;
  disclosedCompartmentIds?: string[];
}

export type RunBasisValidationResult =
  | { ok: true; currentAuthorityEpoch: number }
  | {
      ok: false;
      reason:
        | "compartment_shredded"
        | "space_archived"
        | "bot_changed"
        | "authority_epoch_advanced"
        | "deliberation_changed"
        | "mandate_changed";
      compartmentShredded: boolean;
      currentAuthorityEpoch: number;
    };

export function isSpaceCompartmentShredded(deps: DaemonRouterDeps, space: Space): boolean {
  return (
    (space.status === "dropped" && space.name === "[shredded]") ||
    deps.memoryStore.isCompartmentShredded(space.compartmentId) ||
    deps.store.isCompartmentShredded(space.compartmentId) ||
    deps.store.getPendingShredCompartment(space.compartmentId) !== null
  );
}

export function isBotCompartmentShredded(deps: DaemonRouterDeps, bot: Bot): boolean {
  return (
    (bot.name === "[shredded]" && bot.personaPrompt === "[shredded]") ||
    deps.memoryStore.isCompartmentShredded(bot.compartmentId) ||
    deps.store.isCompartmentShredded(bot.compartmentId) ||
    deps.store.getPendingShredCompartment(bot.compartmentId) !== null
  );
}

export function isCompartmentShreddedAnywhere(deps: DaemonRouterDeps, compartmentId: string): boolean {
  return (
    deps.memoryStore.isCompartmentShredded(compartmentId) ||
    deps.store.isCompartmentShredded(compartmentId) ||
    deps.store.getPendingShredCompartment(compartmentId) !== null
  );
}

/**
 * Captures the exact execution basis (`authorityEpoch`, `compartmentGeneration`, active/flipped
 * Deliberation & Mandate versions) right after deterministic Reflection Beat and BEFORE assembling
 * model context so stale runs can NEVER commit back under a newer authority epoch.
 */
export function captureRunBasis(deps: DaemonRouterDeps, space: Space): RunBasisSnapshot {
  const authorityEpoch = deps.kernel.getAuthorityEpoch();
  const shredded = isSpaceCompartmentShredded(deps, space);
  const deliberationVersions: Record<string, string> = {};
  for (const d of deps.store.listDeliberations(space.id)) {
    deliberationVersions[d.id] = `${d.status}:${d.authorityEpoch}:${d.updatedAtMs}`;
  }
  const mandateVersions: Record<string, string> = {};
  for (const m of deps.store.listMandates(space.id)) {
    mandateVersions[m.id] = `${m.status}:${m.authorityEpoch}:${m.updatedAtMs}`;
  }
  return {
    spaceId: space.id,
    compartmentId: space.compartmentId,
    authorityEpoch,
    compartmentGeneration: shredded ? 0 : 1,
    deliberationVersions,
    mandateVersions,
  };
}

/**
 * Synchronously validates a captured RunBasis immediately before committing `chat_turns`
 * or emitting turn audit events. Rejects if an overturn, revocation, epoch advance, or
 * compartment shred occurred while the turn was in flight.
 */
export function validateRunBasis(deps: DaemonRouterDeps, basis: RunBasisSnapshot): RunBasisValidationResult {
  const currentAuthorityEpoch = deps.kernel.getAuthorityEpoch();
  const currentSpace = deps.store.getSpace(basis.spaceId);
  if (
    !currentSpace ||
    currentSpace.compartmentId !== basis.compartmentId ||
    isSpaceCompartmentShredded(deps, currentSpace) ||
    basis.compartmentGeneration === 0
  ) {
    return {
      ok: false,
      reason: "compartment_shredded",
      compartmentShredded: true,
      currentAuthorityEpoch,
    };
  }

  if (currentSpace.lifecycleState === "archived") {
    return {
      ok: false,
      reason: "space_archived",
      compartmentShredded: false,
      currentAuthorityEpoch,
    };
  }

  if (basis.botId) {
    const currentBot = deps.store.bots.getBot(basis.botId);
    if (
      !currentBot ||
      (basis.botCompartmentId && currentBot.compartmentId !== basis.botCompartmentId) ||
      isBotCompartmentShredded(deps, currentBot)
    ) {
      return { ok: false, reason: "compartment_shredded", compartmentShredded: true, currentAuthorityEpoch };
    }
    const mount = deps.store.bots.listSpaceBots(basis.spaceId).find((sb) => sb.botId === basis.botId);
    if (currentBot.lifecycleState === "archived" || !mount || mount.status === "muted") {
      return { ok: false, reason: "bot_changed", compartmentShredded: false, currentAuthorityEpoch };
    }
  }

  if (basis.disclosedCompartmentIds && basis.disclosedCompartmentIds.length > 0) {
    for (const cmpId of basis.disclosedCompartmentIds) {
      if (isCompartmentShreddedAnywhere(deps, cmpId)) {
        return { ok: false, reason: "compartment_shredded", compartmentShredded: true, currentAuthorityEpoch };
      }
    }
  }

  if (currentAuthorityEpoch !== basis.authorityEpoch) {
    return {
      ok: false,
      reason: "authority_epoch_advanced",
      compartmentShredded: false,
      currentAuthorityEpoch,
    };
  }

  const currentDelibs = deps.store.listDeliberations(basis.spaceId);
  const currentDelibMap = new Map(currentDelibs.map((d) => [d.id, `${d.status}:${d.authorityEpoch}:${d.updatedAtMs}`]));
  for (const [id, prevVer] of Object.entries(basis.deliberationVersions)) {
    if (currentDelibMap.get(id) !== prevVer) {
      return {
        ok: false,
        reason: "deliberation_changed",
        compartmentShredded: false,
        currentAuthorityEpoch,
      };
    }
  }
  for (const d of currentDelibs) {
    if (!(d.id in basis.deliberationVersions) && d.status === "flipped") {
      return {
        ok: false,
        reason: "deliberation_changed",
        compartmentShredded: false,
        currentAuthorityEpoch,
      };
    }
  }

  const currentMandates = deps.store.listMandates(basis.spaceId);
  const currentMandateMap = new Map(
    currentMandates.map((m) => [m.id, `${m.status}:${m.authorityEpoch}:${m.updatedAtMs}`]),
  );
  for (const [id, prevVer] of Object.entries(basis.mandateVersions)) {
    if (currentMandateMap.get(id) !== prevVer) {
      return {
        ok: false,
        reason: "mandate_changed",
        compartmentShredded: false,
        currentAuthorityEpoch,
      };
    }
  }
  for (const m of currentMandates) {
    if (!(m.id in basis.mandateVersions) && (m.status === "flipped" || m.status === "revoked")) {
      return {
        ok: false,
        reason: "mandate_changed",
        compartmentShredded: false,
        currentAuthorityEpoch,
      };
    }
  }

  return { ok: true, currentAuthorityEpoch };
}

export function buildStaleRunBasisPayload(
  basis: RunBasisSnapshot,
  check: Extract<RunBasisValidationResult, { ok: false }>,
) {
  return {
    error: "StaleRunBasis",
    stale: true,
    reason: check.reason,
    compartmentShredded: check.compartmentShredded,
    capturedBasis: {
      spaceId: basis.spaceId,
      compartmentId: basis.compartmentId,
      authorityEpoch: basis.authorityEpoch,
      compartmentGeneration: basis.compartmentGeneration,
    },
    currentAuthorityEpoch: check.currentAuthorityEpoch,
  };
}
