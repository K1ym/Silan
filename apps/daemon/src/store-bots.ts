import crypto from "node:crypto";
import {
  AttachSpaceBotInputSchema,
  attenuateBotCapPreset,
  attenuateBotDisclosurePolicy,
  BotCapPresetSchema,
  BotDisclosurePolicySchema,
  CreateBotInputSchema,
  DEFAULT_BOT_CAP_PRESET,
  DEFAULT_BOT_DISCLOSURE_POLICY,
  PartialBotDisclosurePolicySchema,
  UpdateBotInputSchema,
  UpdateSpaceBotInputSchema,
  type AttachSpaceBotInput,
  type Bot,
  type CreateBotInput,
  type CreateWorkstreamBindingInput,
  type Space,
  type SpaceBot,
  type UpdateBotInput,
  type UpdateSpaceBotInput,
  type WorkstreamBinding,
} from "../../../packages/contracts/src/index.ts";
import { CompartmentShreddedError } from "../../../packages/memory/src/index.ts";
import {
  archiveWorkstreamBindingInDb,
  createWorkstreamBindingInDb,
  deriveBotHandle,
  initBotStoreSchema,
  listBotChatTurnsInDb,
  listWorkstreamBindingsInDb,
  mapBotRow,
  mapSpaceBotRow,
  recordBotChatTurnInDb,
  type BotChatTurnRecord,
  type BotRow,
  type SpaceBotRow,
} from "./store-bots-schema.ts";
import { isDaemonCompartmentShreddedInDb, type StoreTxHelpers } from "./store-ext.ts";
import { mapSpaceRow, type SpaceRow } from "./store-mappers.ts";
import { isReservedCompartmentId } from "./types.ts";

export type { BotChatTurnRecord };

export class BotStore {
  private readonly h: StoreTxHelpers;

  constructor(helpers: StoreTxHelpers) {
    this.h = helpers;
    initBotStoreSchema(this.h.db);
  }

  createBot(raw: CreateBotInput, authorityEpoch: number): Bot {
    const input = CreateBotInputSchema.parse(raw);
    const id = input.id ?? `bot_${crypto.randomUUID()}`;
    const handle = deriveBotHandle(input.name, input.handle);
    const compartmentId = input.compartmentId ?? `cmp_bot_${id}`;
    if (compartmentId === "cmp_global" || isReservedCompartmentId(compartmentId)) {
      throw new Error(`ReservedCompartmentId: '${compartmentId}' cannot be assigned to a Bot`);
    }
    const capPreset = BotCapPresetSchema.parse(input.capPreset ?? DEFAULT_BOT_CAP_PRESET);
    const disclosurePolicy = BotDisclosurePolicySchema.parse(
      input.disclosurePolicy ?? DEFAULT_BOT_DISCLOSURE_POLICY,
    );
    const now = this.h.nowMs();
    return this.h.runInTx(() => {
      this.h.db
        .prepare(
          `INSERT INTO bots(
             id, name, handle, handle_lower, description, discipline, persona_prompt,
             lifecycle_state, archived_at_ms, compartment_id, default_provider, default_model,
             default_harness, tool_whitelist_json, cap_preset_json, disclosure_policy_json,
             tags_json, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.name,
          handle,
          handle.toLowerCase(),
          input.description ?? null,
          input.discipline ?? null,
          input.personaPrompt,
          compartmentId,
          input.defaultProvider ?? null,
          input.defaultModel ?? null,
          input.defaultHarness,
          JSON.stringify(input.toolWhitelist),
          JSON.stringify(capPreset),
          JSON.stringify(disclosurePolicy),
          JSON.stringify(input.tags),
          now,
          now,
        );
      const bot = mapBotRow(this.h.db.prepare(`SELECT * FROM bots WHERE id = ?`).get(id) as unknown as BotRow);
      const ev = this.h.insertEventInTx({
        type: "bot.created",
        spaceId: null,
        entityId: bot.id,
        authorityEpoch,
        payload: { name: bot.name, handle: bot.handle, compartmentId: bot.compartmentId, defaultHarness: bot.defaultHarness },
      });
      return { result: bot, events: [ev] };
    });
  }

  getBot(id: string): Bot | undefined {
    const row = this.h.db.prepare(`SELECT * FROM bots WHERE id = ?`).get(id) as BotRow | undefined;
    return row ? mapBotRow(row) : undefined;
  }

  getBotByHandle(handle: string): Bot | undefined {
    const row = this.h.db
      .prepare(`SELECT * FROM bots WHERE handle_lower = ?`)
      .get(handle.trim().toLowerCase()) as BotRow | undefined;
    return row ? mapBotRow(row) : undefined;
  }

  getBotByCompartment(compartmentId: string): Bot | undefined {
    const row = this.h.db
      .prepare(`SELECT * FROM bots WHERE compartment_id = ?`)
      .get(compartmentId) as BotRow | undefined;
    return row ? mapBotRow(row) : undefined;
  }

  listBots(opts?: { includeArchived?: boolean }): Bot[] {
    const sql = opts?.includeArchived
      ? `SELECT * FROM bots ORDER BY created_at_ms ASC`
      : `SELECT * FROM bots WHERE lifecycle_state = 'active' ORDER BY created_at_ms ASC`;
    return (this.h.db.prepare(sql).all() as unknown as BotRow[]).map(mapBotRow);
  }

  getExcludedBotCompartmentIds(): string[] {
    const rows = this.h.db
      .prepare(`SELECT compartment_id, disclosure_policy_json FROM bots`)
      .all() as unknown as Array<{ compartment_id: string; disclosure_policy_json: string }>;
    const excluded: string[] = [];
    for (const r of rows) {
      if (isDaemonCompartmentShreddedInDb(this.h.db, r.compartment_id)) {
        excluded.push(r.compartment_id);
        continue;
      }
      try {
        const policy = BotDisclosurePolicySchema.parse(JSON.parse(r.disclosure_policy_json));
        if (!policy.shareWithBrain) excluded.push(r.compartment_id);
      } catch {
        // Ignore malformed legacy policy
      }
    }
    return excluded;
  }

  updateBot(id: string, raw: UpdateBotInput, authorityEpoch: number): Bot | undefined {
    const input = UpdateBotInputSchema.parse(raw);
    return this.h.runInTx(() => {
      const existingRow = this.h.db.prepare(`SELECT * FROM bots WHERE id = ?`).get(id) as BotRow | undefined;
      if (!existingRow) return { result: undefined, events: [] };
      const existing = mapBotRow(existingRow);
      if (isDaemonCompartmentShreddedInDb(this.h.db, existing.compartmentId)) {
        throw new CompartmentShreddedError(existing.compartmentId, "bot_update");
      }
      const now = this.h.nowMs();
      const nextHandle = input.handle ?? existing.handle;
      const nextCap = input.capPreset ?? existing.capPreset;
      const nextDisclosure = input.disclosurePolicy
        ? BotDisclosurePolicySchema.parse({ ...existing.disclosurePolicy, ...input.disclosurePolicy })
        : existing.disclosurePolicy;

      this.h.db
        .prepare(
          `UPDATE bots
           SET name = ?, handle = ?, handle_lower = ?, description = ?, discipline = ?,
               persona_prompt = ?, default_provider = ?, default_model = ?, default_harness = ?,
               tool_whitelist_json = ?, cap_preset_json = ?, disclosure_policy_json = ?,
               tags_json = ?, updated_at_ms = ?
           WHERE id = ?`,
        )
        .run(
          input.name ?? existing.name,
          nextHandle,
          nextHandle.toLowerCase(),
          input.description === undefined ? (existing.description ?? null) : input.description,
          input.discipline === undefined ? (existing.discipline ?? null) : input.discipline,
          input.personaPrompt ?? existing.personaPrompt,
          input.defaultProvider === undefined ? (existing.defaultProvider ?? null) : input.defaultProvider,
          input.defaultModel === undefined ? (existing.defaultModel ?? null) : input.defaultModel,
          input.defaultHarness ?? existing.defaultHarness,
          JSON.stringify(input.toolWhitelist ?? existing.toolWhitelist),
          JSON.stringify(nextCap),
          JSON.stringify(nextDisclosure),
          JSON.stringify(input.tags ?? existing.tags),
          now,
          id,
        );

      if (input.capPreset || input.disclosurePolicy) {
        const mounts = this.h.db
          .prepare(`SELECT space_id, cap_ceiling_json, disclosure_override_json FROM space_bots WHERE bot_id = ?`)
          .all(id) as unknown as Array<{
          space_id: string;
          cap_ceiling_json: string;
          disclosure_override_json: string | null;
        }>;
        for (const m of mounts) {
          const prevCeil = BotCapPresetSchema.parse(JSON.parse(m.cap_ceiling_json));
          const attenuatedCap = attenuateBotCapPreset(nextCap, prevCeil);
          const prevDisc = m.disclosure_override_json
            ? PartialBotDisclosurePolicySchema.parse(JSON.parse(m.disclosure_override_json))
            : null;
          const attenuatedDisc = prevDisc ? attenuateBotDisclosurePolicy(nextDisclosure, prevDisc) : null;
          this.h.db
            .prepare(
              `UPDATE space_bots
               SET cap_ceiling_json = ?, disclosure_override_json = ?, updated_at_ms = ?
               WHERE space_id = ? AND bot_id = ?`,
            )
            .run(JSON.stringify(attenuatedCap), attenuatedDisc ? JSON.stringify(attenuatedDisc) : null, now, m.space_id, id);
        }
      }

      const updated = mapBotRow(this.h.db.prepare(`SELECT * FROM bots WHERE id = ?`).get(id) as unknown as BotRow);
      const ev = this.h.insertEventInTx({
        type: "bot.updated",
        spaceId: null,
        entityId: updated.id,
        authorityEpoch,
        payload: { name: updated.name, handle: updated.handle, defaultHarness: updated.defaultHarness },
      });
      return { result: updated, events: [ev] };
    });
  }

  archiveBot(id: string, authorityEpoch: number, reason?: string): Bot | undefined {
    return this.h.runInTx(() => {
      const existing = this.h.db.prepare(`SELECT compartment_id FROM bots WHERE id = ?`).get(id) as
        | { compartment_id: string }
        | undefined;
      if (!existing) return { result: undefined, events: [] };
      if (isDaemonCompartmentShreddedInDb(this.h.db, existing.compartment_id)) {
        throw new CompartmentShreddedError(existing.compartment_id, "bot_archive");
      }
      const now = this.h.nowMs();
      this.h.db
        .prepare(`UPDATE bots SET lifecycle_state = 'archived', archived_at_ms = COALESCE(archived_at_ms, ?), updated_at_ms = ? WHERE id = ?`)
        .run(now, now, id);
      const updated = mapBotRow(this.h.db.prepare(`SELECT * FROM bots WHERE id = ?`).get(id) as unknown as BotRow);
      const ev = this.h.insertEventInTx({
        type: "bot.archived",
        spaceId: null,
        entityId: updated.id,
        authorityEpoch,
        payload: { compartmentId: updated.compartmentId, ...(reason ? { reason } : {}) },
      });
      return { result: updated, events: [ev] };
    });
  }

  wakeBot(id: string, authorityEpoch: number, reason?: string): Bot | undefined {
    return this.h.runInTx(() => {
      const existing = this.h.db.prepare(`SELECT compartment_id FROM bots WHERE id = ?`).get(id) as
        | { compartment_id: string }
        | undefined;
      if (!existing) return { result: undefined, events: [] };
      if (isDaemonCompartmentShreddedInDb(this.h.db, existing.compartment_id)) {
        throw new CompartmentShreddedError(existing.compartment_id, "bot_wake");
      }
      const now = this.h.nowMs();
      this.h.db
        .prepare(`UPDATE bots SET lifecycle_state = 'active', archived_at_ms = NULL, updated_at_ms = ? WHERE id = ?`)
        .run(now, id);
      const updated = mapBotRow(this.h.db.prepare(`SELECT * FROM bots WHERE id = ?`).get(id) as unknown as BotRow);
      const ev = this.h.insertEventInTx({
        type: "bot.woken",
        spaceId: null,
        entityId: updated.id,
        authorityEpoch,
        payload: { compartmentId: updated.compartmentId, ...(reason ? { reason } : {}) },
      });
      return { result: updated, events: [ev] };
    });
  }

  archiveSpace(spaceId: string, authorityEpoch: number, reason?: string): Space | undefined {
    return this.h.runInTx(() => {
      const existing = this.h.db.prepare(`SELECT compartment_id FROM spaces WHERE id = ?`).get(spaceId) as
        | { compartment_id: string }
        | undefined;
      if (!existing) return { result: undefined, events: [] };
      if (isDaemonCompartmentShreddedInDb(this.h.db, existing.compartment_id)) {
        throw new CompartmentShreddedError(existing.compartment_id, "space_archive");
      }
      const now = this.h.nowMs();
      this.h.db
        .prepare(`UPDATE spaces SET lifecycle_state = 'archived', archived_at_ms = COALESCE(archived_at_ms, ?), updated_at_ms = ? WHERE id = ?`)
        .run(now, now, spaceId);
      const updated = mapSpaceRow(this.h.db.prepare(`SELECT * FROM spaces WHERE id = ?`).get(spaceId) as unknown as SpaceRow);
      const ev = this.h.insertEventInTx({
        type: "space.archived",
        spaceId: updated.id,
        entityId: updated.id,
        authorityEpoch,
        payload: { compartmentId: updated.compartmentId, ...(reason ? { reason } : {}) },
      });
      return { result: updated, events: [ev] };
    });
  }

  wakeSpace(spaceId: string, authorityEpoch: number, reason?: string): Space | undefined {
    return this.h.runInTx(() => {
      const existing = this.h.db.prepare(`SELECT compartment_id FROM spaces WHERE id = ?`).get(spaceId) as
        | { compartment_id: string }
        | undefined;
      if (!existing) return { result: undefined, events: [] };
      if (isDaemonCompartmentShreddedInDb(this.h.db, existing.compartment_id)) {
        throw new CompartmentShreddedError(existing.compartment_id, "space_wake");
      }
      const now = this.h.nowMs();
      this.h.db
        .prepare(`UPDATE spaces SET lifecycle_state = 'active', archived_at_ms = NULL, updated_at_ms = ? WHERE id = ?`)
        .run(now, spaceId);
      const updated = mapSpaceRow(this.h.db.prepare(`SELECT * FROM spaces WHERE id = ?`).get(spaceId) as unknown as SpaceRow);
      const ev = this.h.insertEventInTx({
        type: "space.woken",
        spaceId: updated.id,
        entityId: updated.id,
        authorityEpoch,
        payload: { compartmentId: updated.compartmentId, ...(reason ? { reason } : {}) },
      });
      return { result: updated, events: [ev] };
    });
  }

  attachBotToSpace(spaceId: string, raw: AttachSpaceBotInput, authorityEpoch: number): SpaceBot {
    const input = AttachSpaceBotInputSchema.parse(raw);
    const bot = this.getBot(input.botId);
    if (!bot) throw new Error(`BotNotFound: '${input.botId}'`);
    if (isDaemonCompartmentShreddedInDb(this.h.db, bot.compartmentId)) {
      throw new CompartmentShreddedError(bot.compartmentId, "attach_bot");
    }
    if (bot.lifecycleState === "archived") throw new Error(`BotArchived: wake bot '${bot.id}' before attaching`);
    const spaceRow = this.h.db.prepare(`SELECT compartment_id FROM spaces WHERE id = ?`).get(spaceId) as
      | { compartment_id: string }
      | undefined;
    if (spaceRow && isDaemonCompartmentShreddedInDb(this.h.db, spaceRow.compartment_id)) {
      throw new CompartmentShreddedError(spaceRow.compartment_id, "attach_bot");
    }
    const attenuatedCap = attenuateBotCapPreset(bot.capPreset, input.capCeiling);
    const attenuatedDisclosure = input.disclosureOverride
      ? attenuateBotDisclosurePolicy(bot.disclosurePolicy, input.disclosureOverride)
      : null;
    const now = this.h.nowMs();
    return this.h.runInTx(() => {
      this.h.db
        .prepare(
          `INSERT INTO space_bots(
             space_id, bot_id, role_label, status, provider_override, model_override,
             harness_override, cap_ceiling_json, disclosure_override_json, auto_attached,
             mounted_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(space_id, bot_id) DO UPDATE SET
             role_label = excluded.role_label, status = excluded.status,
             provider_override = excluded.provider_override, model_override = excluded.model_override,
             harness_override = excluded.harness_override, cap_ceiling_json = excluded.cap_ceiling_json,
             disclosure_override_json = excluded.disclosure_override_json, updated_at_ms = excluded.updated_at_ms`,
        )
        .run(
          spaceId,
          input.botId,
          input.roleLabel ?? null,
          input.status,
          input.providerOverride ?? null,
          input.modelOverride ?? null,
          input.harnessOverride ?? null,
          JSON.stringify(attenuatedCap),
          attenuatedDisclosure ? JSON.stringify(attenuatedDisclosure) : null,
          input.autoAttached ? 1 : 0,
          now,
          now,
        );
      const sb = mapSpaceBotRow(
        this.h.db.prepare(`SELECT * FROM space_bots WHERE space_id = ? AND bot_id = ?`).get(spaceId, input.botId) as unknown as SpaceBotRow,
      );
      const ev = this.h.insertEventInTx({
        type: "space_bot.attached",
        spaceId,
        entityId: bot.id,
        authorityEpoch,
        payload: { botId: bot.id, handle: bot.handle, autoAttached: sb.autoAttached, status: sb.status },
      });
      return { result: sb, events: [ev] };
    });
  }

  updateSpaceBot(
    spaceId: string,
    botId: string,
    raw: UpdateSpaceBotInput,
    authorityEpoch: number,
    opts?: { tightenOnly?: boolean },
  ): SpaceBot | undefined {
    const input = UpdateSpaceBotInputSchema.parse(raw);
    const bot = this.getBot(botId);
    if (!bot) return undefined;
    return this.h.runInTx(() => {
      const existingRow = this.h.db
        .prepare(`SELECT * FROM space_bots WHERE space_id = ? AND bot_id = ?`)
        .get(spaceId, botId) as SpaceBotRow | undefined;
      if (!existingRow) return { result: undefined, events: [] };
      if (isDaemonCompartmentShreddedInDb(this.h.db, bot.compartmentId)) {
        throw new CompartmentShreddedError(bot.compartmentId, "update_space_bot");
      }
      const existing = mapSpaceBotRow(existingRow);
      if (opts?.tightenOnly && input.disclosureOverride === null) {
        throw new Error("SovereignGateDenied: space-bound human cannot clear disclosureOverride");
      }
      const capBase = opts?.tightenOnly ? existing.capCeiling : bot.capPreset;
      const nextCap = input.capCeiling ? attenuateBotCapPreset(capBase, input.capCeiling) : existing.capCeiling;
      const discBase = opts?.tightenOnly
        ? attenuateBotDisclosurePolicy(bot.disclosurePolicy, existing.disclosureOverride)
        : bot.disclosurePolicy;
      const nextDisclosure =
        input.disclosureOverride === undefined
          ? (existing.disclosureOverride ?? null)
          : input.disclosureOverride === null
            ? null
            : attenuateBotDisclosurePolicy(discBase, input.disclosureOverride);
      const now = this.h.nowMs();
      this.h.db
        .prepare(
          `UPDATE space_bots
           SET role_label = ?, status = ?, provider_override = ?, model_override = ?,
               harness_override = ?, cap_ceiling_json = ?, disclosure_override_json = ?, updated_at_ms = ?
           WHERE space_id = ? AND bot_id = ?`,
        )
        .run(
          input.roleLabel === undefined ? (existing.roleLabel ?? null) : input.roleLabel,
          input.status ?? existing.status,
          input.providerOverride === undefined ? (existing.providerOverride ?? null) : input.providerOverride,
          input.modelOverride === undefined ? (existing.modelOverride ?? null) : input.modelOverride,
          input.harnessOverride === undefined ? (existing.harnessOverride ?? null) : input.harnessOverride,
          JSON.stringify(nextCap),
          nextDisclosure ? JSON.stringify(nextDisclosure) : null,
          now,
          spaceId,
          botId,
        );
      const updated = mapSpaceBotRow(
        this.h.db.prepare(`SELECT * FROM space_bots WHERE space_id = ? AND bot_id = ?`).get(spaceId, botId) as unknown as SpaceBotRow,
      );
      const ev = this.h.insertEventInTx({
        type: "space_bot.updated",
        spaceId,
        entityId: botId,
        authorityEpoch,
        payload: { botId, status: updated.status },
      });
      return { result: updated, events: [ev] };
    });
  }

  detachBotFromSpace(spaceId: string, botId: string, authorityEpoch: number): boolean {
    return this.h.runInTx(() => {
      const res = this.h.db.prepare(`DELETE FROM space_bots WHERE space_id = ? AND bot_id = ?`).run(spaceId, botId);
      if (Number(res.changes) === 0) return { result: false, events: [] };
      const ev = this.h.insertEventInTx({
        type: "space_bot.detached",
        spaceId,
        entityId: botId,
        authorityEpoch,
        payload: { botId },
      });
      return { result: true, events: [ev] };
    });
  }

  listSpaceBots(spaceId: string): SpaceBot[] {
    return (
      this.h.db.prepare(`SELECT * FROM space_bots WHERE space_id = ? ORDER BY mounted_at_ms ASC`).all(spaceId) as unknown as SpaceBotRow[]
    ).map(mapSpaceBotRow);
  }

  listBotSpaces(botId: string): SpaceBot[] {
    return (
      this.h.db.prepare(`SELECT * FROM space_bots WHERE bot_id = ? ORDER BY mounted_at_ms ASC`).all(botId) as unknown as SpaceBotRow[]
    ).map(mapSpaceBotRow);
  }

  createWorkstreamBinding(spaceId: string, compartmentId: string, raw: CreateWorkstreamBindingInput, authorityEpoch: number): WorkstreamBinding {
    return createWorkstreamBindingInDb(this.h, spaceId, compartmentId, raw, authorityEpoch);
  }

  listWorkstreamBindings(spaceId: string, opts?: { includeArchived?: boolean }): WorkstreamBinding[] {
    return listWorkstreamBindingsInDb(this.h.db, spaceId, opts);
  }

  archiveWorkstreamBinding(spaceId: string, bindingId: string, authorityEpoch: number): WorkstreamBinding | undefined {
    return archiveWorkstreamBindingInDb(this.h, spaceId, bindingId, authorityEpoch);
  }

  recordBotChatTurn(input: Omit<BotChatTurnRecord, "createdAtMs"> & { createdAtMs?: number }): BotChatTurnRecord {
    return recordBotChatTurnInDb(this.h.db, { ...input, createdAtMs: input.createdAtMs ?? this.h.nowMs() });
  }

  listBotChatTurns(botId: string, conversationId: string, limit = 12): BotChatTurnRecord[] {
    return listBotChatTurnsInDb(this.h.db, botId, conversationId, limit);
  }
}
