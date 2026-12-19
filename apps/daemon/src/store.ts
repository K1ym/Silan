import crypto from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  Commitment,
  CreateDeliberationInput,
  CreateMandateInput,
  CreateSpaceInput,
  DaemonEvent,
  DaemonEventBatch,
  DaemonEventType,
  Deliberation,
  FlipCondition,
  FlipDeliberationInput,
  FlipMandateInput,
  Mandate,
  Space,
  SpendBudgetConfig,
  SpendRecord,
  UpdateSpaceInput,
} from "../../../packages/contracts/src/index.ts";
import {
  CreateDeliberationInputSchema,
  CreateMandateInputSchema,
  CreateSpaceInputSchema,
  DaemonEventBatchSchema,
  DaemonEventSchema,
  FlipDeliberationInputSchema,
  FlipMandateInputSchema,
  UpdateSpaceInputSchema,
} from "../../../packages/contracts/src/index.ts";
import type { SpendPersistenceStore } from "../../../packages/ports/src/model/index.ts";
import { BotStore } from "./store-bots.ts";
import { ContractDriftStore } from "./store-contracts.ts";
import { IsolatedRunStore } from "./store-isolated.ts";
import { ensureChatHistorySchema } from "./store-settings.ts";
import { isReservedCompartmentId } from "./types.ts";
import {
  clearCompartmentRecordsInDb, clearPendingShredCompartmentInDb, createCommitmentInDb,
  getCommitmentInDb, getPendingShredCompartmentInDb, isDaemonCompartmentShreddedInDb,
  listChatTurnsInDb, listCommitmentsInDb, listCompartmentRecordsInDb,
  listPendingShredCompartmentsForRecordInDb, listPendingShredCompartmentsInDb,
  markPendingShredCompartmentInDb, purgeDaemonCompartmentData, recordChatTurnInDb,
  removeCompartmentRecordInDb, trackCompartmentRecordInDb, truncateEventText, updateCommitmentInDb,
  type CreateCommitmentInput, type PurgeDaemonCompartmentResult, type StoreTxHelpers, type UpdateCommitmentInput,
} from "./store-ext.ts";
import {
  insertSpendRecord,
  queryDailySpendUsd,
  querySpendSummary,
  queryTaskSpendUsd,
  readSpendBudget,
  writeSpendBudget,
} from "./store-ledger.ts";
import type { ChatTurnRecord, DeliberationRow, EventRow, MandateRow, SpaceRow } from "./store-mappers.ts";
import {
  initDaemonSchema,
  mapDeliberationRow,
  mapEventRow,
  mapMandateRow,
  mapSpaceRow,
} from "./store-mappers.ts";

export interface DaemonStoreOptions {
  dataDir: string;
  nowMs?: () => number;
  initialBudget?: Partial<SpendBudgetConfig>;
  onEventCommitted?: (event: DaemonEvent) => void;
}

/**
 * Persistent daemon state store (daemon.sqlite — isolated from Ring-0 kernel.sqlite)
 * with strictly serialized BEGIN IMMEDIATE mutations and monotonic projection cursors.
 */
export class DaemonStore {
  readonly dbPath: string;
  readonly bots: BotStore;
  readonly contracts: ContractDriftStore;
  readonly isolated: IsolatedRunStore;
  private readonly db: DatabaseSync;
  private readonly nowMs: () => number;
  private onEventCommitted?: (event: DaemonEvent) => void;
  private closed = false;

  constructor(opts: DaemonStoreOptions) {
    this.dbPath = path.join(opts.dataDir, "daemon.sqlite");
    this.db = new DatabaseSync(this.dbPath);
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.onEventCommitted = opts.onEventCommitted;
    initDaemonSchema(this.db, opts.initialBudget);
    this.bots = new BotStore(this.txHelpers());
    ensureChatHistorySchema(this.db);
    this.contracts = new ContractDriftStore(this.txHelpers());
    this.isolated = new IsolatedRunStore(this.txHelpers());
  }

  getDatabase(): DatabaseSync { return this.db; }

  setEventListener(listener: (event: DaemonEvent) => void): void {
    this.onEventCommitted = listener;
  }

  private runInTx<T>(fn: () => { result: T; events: DaemonEvent[] }): T {
    this.db.exec("BEGIN IMMEDIATE");
    let committed: { result: T; events: DaemonEvent[] };
    try {
      committed = fn();
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    for (const ev of committed.events) {
      this.onEventCommitted?.(ev);
    }
    return committed.result;
  }

  private insertEventInTx(params: {
    type: DaemonEventType;
    spaceId?: string | null;
    entityId?: string;
    authorityEpoch: number;
    payload?: Record<string, unknown>;
    timestampMs?: number;
  }): DaemonEvent {
    const ts = params.timestampMs ?? this.nowMs();
    const res = this.db
      .prepare(
        `INSERT INTO daemon_events(type, space_id, entity_id, authority_epoch, timestamp_ms, payload_json)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.type,
        params.spaceId ?? null,
        params.entityId ?? null,
        params.authorityEpoch,
        ts,
        JSON.stringify(params.payload ?? {}),
      );
    return DaemonEventSchema.parse({
      cursor: Number(res.lastInsertRowid),
      type: params.type,
      spaceId: params.spaceId ?? null,
      entityId: params.entityId,
      authorityEpoch: params.authorityEpoch,
      timestampMs: ts,
      payload: params.payload ?? {},
    });
  }

  emitEvent(params: {
    type: DaemonEventType;
    spaceId?: string | null;
    entityId?: string;
    authorityEpoch: number;
    payload?: Record<string, unknown>;
  }): DaemonEvent {
    return this.runInTx(() => {
      const ev = this.insertEventInTx(params);
      return { result: ev, events: [ev] };
    });
  }

  getLatestCursor(): number {
    const row = this.db.prepare(`SELECT COALESCE(MAX(cursor), 0) AS c FROM daemon_events`).get() as { c: number };
    return Number(row.c);
  }

  getEventsAfter(afterCursor: number, limit = 100): DaemonEventBatch {
    const safeAfter = Math.max(0, Math.floor(afterCursor));
    const safeLimit = Math.min(500, Math.max(1, Math.floor(limit)));
    const rows = this.db
      .prepare(`SELECT * FROM daemon_events WHERE cursor > ? ORDER BY cursor ASC LIMIT ?`)
      .all(safeAfter, safeLimit + 1) as unknown as EventRow[];
    const hasMore = rows.length > safeLimit;
    const events = (hasMore ? rows.slice(0, safeLimit) : rows).map(mapEventRow);
    const latestCursor =
      events.length > 0 ? events[events.length - 1].cursor : Math.max(safeAfter, this.getLatestCursor());
    return DaemonEventBatchSchema.parse({ cursor: latestCursor, events, hasMore });
  }

  createSpace(raw: CreateSpaceInput, authorityEpoch: number): Space {
    const input = CreateSpaceInputSchema.parse(raw);
    const now = this.nowMs();
    const id = input.id ?? `spc_${crypto.randomUUID()}`;
    const compartmentId = input.compartmentId ?? (id === "global" ? "cmp_space_global" : `cmp_${id}`);
    if (isReservedCompartmentId(compartmentId) || compartmentId === "cmp_global") {
      throw new Error(`ReservedCompartmentId: '${compartmentId}' is reserved for system/global/isolated internals`);
    }

    return this.runInTx(() => {
      this.db
        .prepare(
          `INSERT INTO spaces(
             id, name, description, status, compartment_id, mounted_folders_json, is_code_space, tags_json, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.name,
          input.description ?? null,
          input.status,
          compartmentId,
          JSON.stringify(input.mountedFolders),
          input.isCodeSpace ? 1 : 0,
          JSON.stringify(input.tags),
          now,
          now,
        );
      const space = mapSpaceRow(this.db.prepare(`SELECT * FROM spaces WHERE id = ?`).get(id) as unknown as SpaceRow);
      const ev = this.insertEventInTx({
        type: "space.created",
        spaceId: space.id,
        entityId: space.id,
        authorityEpoch,
        payload: { name: space.name, compartmentId: space.compartmentId, status: space.status },
      });
      return { result: space, events: [ev] };
    });
  }

  listSpaces(opts?: { includeArchived?: boolean }): Space[] {
    const sql = opts?.includeArchived
      ? `SELECT * FROM spaces ORDER BY created_at_ms ASC`
      : `SELECT * FROM spaces WHERE lifecycle_state = 'active' ORDER BY created_at_ms ASC`;
    return (this.db.prepare(sql).all() as unknown as SpaceRow[]).map(mapSpaceRow);
  }

  getSpace(id: string): Space | undefined {
    const row = this.db.prepare(`SELECT * FROM spaces WHERE id = ?`).get(id) as SpaceRow | undefined;
    return row ? mapSpaceRow(row) : undefined;
  }

  getSpaceByCompartment(compartmentId: string): Space | undefined {
    const row = this.db.prepare(`SELECT * FROM spaces WHERE compartment_id = ?`).get(compartmentId) as
      | SpaceRow
      | undefined;
    return row ? mapSpaceRow(row) : undefined;
  }

  updateSpace(id: string, raw: UpdateSpaceInput, authorityEpoch: number): Space | undefined {
    const input = UpdateSpaceInputSchema.parse(raw);
    return this.runInTx(() => {
      const existing = this.db.prepare(`SELECT * FROM spaces WHERE id = ?`).get(id) as SpaceRow | undefined;
      if (!existing) return { result: undefined, events: [] };
      const now = this.nowMs();
      const nextDesc =
        input.description === undefined ? existing.description : input.description === null ? null : input.description;
      this.db
        .prepare(
          `UPDATE spaces
           SET name = ?, description = ?, status = ?, mounted_folders_json = ?, is_code_space = ?, tags_json = ?, updated_at_ms = ?
           WHERE id = ?`,
        )
        .run(
          input.name ?? existing.name,
          nextDesc,
          input.status ?? existing.status,
          input.mountedFolders ? JSON.stringify(input.mountedFolders) : existing.mounted_folders_json,
          input.isCodeSpace === undefined ? existing.is_code_space : input.isCodeSpace ? 1 : 0,
          input.tags ? JSON.stringify(input.tags) : existing.tags_json,
          now,
          id,
        );
      const updated = mapSpaceRow(this.db.prepare(`SELECT * FROM spaces WHERE id = ?`).get(id) as unknown as SpaceRow);
      const ev = this.insertEventInTx({
        type: "space.updated",
        spaceId: updated.id,
        entityId: updated.id,
        authorityEpoch,
        payload: { name: updated.name, status: updated.status },
      });
      return { result: updated, events: [ev] };
    });
  }

  deleteSpace(id: string, authorityEpoch: number): Space | undefined {
    return this.runInTx(() => {
      const existing = this.db.prepare(`SELECT * FROM spaces WHERE id = ?`).get(id) as SpaceRow | undefined;
      if (!existing) return { result: undefined, events: [] };
      const space = mapSpaceRow(existing);
      this.db.prepare(`DELETE FROM spaces WHERE id = ?`).run(id);
      const ev = this.insertEventInTx({
        type: "space.deleted",
        spaceId: space.id,
        entityId: space.id,
        authorityEpoch,
        payload: { compartmentId: space.compartmentId },
      });
      return { result: space, events: [ev] };
    });
  }

  createMandate(raw: CreateMandateInput, authorityEpoch: number): Mandate {
    const input = CreateMandateInputSchema.parse(raw);
    const id = input.id ?? `mnd_${crypto.randomUUID()}`;
    const now = this.nowMs();

    return this.runInTx(() => {
      if (input.deliberationId !== undefined) {
        const linked = this.db
          .prepare(`SELECT space_id FROM deliberations WHERE id = ?`)
          .get(input.deliberationId) as { space_id: string } | undefined;
        if (!linked || linked.space_id !== input.spaceId) {
          throw new Error("CrossSpaceLinkDenied: deliberationId must belong to the same space");
        }
      }
      this.db
        .prepare(
          `INSERT INTO mandates(
             id, space_id, title, statement, constraints_json, status, authority_epoch, deliberation_id,
             flipped_reason, flipped_at_ms, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, NULL, NULL, ?, ?)`,
        )
        .run(
          id,
          input.spaceId,
          input.title,
          input.statement,
          JSON.stringify(input.constraints),
          authorityEpoch,
          input.deliberationId ?? null,
          now,
          now,
        );
      const mandate = mapMandateRow(
        this.db.prepare(`SELECT * FROM mandates WHERE id = ?`).get(id) as unknown as MandateRow,
      );
      const ev = this.insertEventInTx({
        type: "mandate.created",
        spaceId: mandate.spaceId,
        entityId: mandate.id,
        authorityEpoch,
        payload: { title: mandate.title, status: mandate.status },
      });
      return { result: mandate, events: [ev] };
    });
  }

  listMandates(spaceId?: string): Mandate[] {
    const rows = (
      spaceId
        ? this.db.prepare(`SELECT * FROM mandates WHERE space_id = ? ORDER BY created_at_ms ASC`).all(spaceId)
        : this.db.prepare(`SELECT * FROM mandates ORDER BY created_at_ms ASC`).all()
    ) as unknown as MandateRow[];
    return rows.map(mapMandateRow);
  }

  getMandate(id: string): Mandate | undefined {
    const row = this.db.prepare(`SELECT * FROM mandates WHERE id = ?`).get(id) as MandateRow | undefined;
    return row ? mapMandateRow(row) : undefined;
  }

  flipMandate(id: string, raw: FlipMandateInput, newAuthorityEpoch: number): Mandate | undefined {
    const input = FlipMandateInputSchema.parse(raw);
    const now = this.nowMs();
    return this.runInTx(() => {
      const existing = this.db.prepare(`SELECT * FROM mandates WHERE id = ?`).get(id) as MandateRow | undefined;
      if (!existing) return { result: undefined, events: [] };
      const nextStatement = input.replacementStatement ?? existing.statement;
      this.db
        .prepare(
          `UPDATE mandates
           SET status = 'flipped', statement = ?, authority_epoch = ?, flipped_reason = ?, flipped_at_ms = ?, updated_at_ms = ?
           WHERE id = ?`,
        )
        .run(nextStatement, newAuthorityEpoch, input.reason, now, now, id);
      const mandate = mapMandateRow(
        this.db.prepare(`SELECT * FROM mandates WHERE id = ?`).get(id) as unknown as MandateRow,
      );
      const ev = this.insertEventInTx({
        type: "mandate.flipped",
        spaceId: mandate.spaceId,
        entityId: mandate.id,
        authorityEpoch: newAuthorityEpoch,
        payload: {
          title: mandate.title,
          reason: truncateEventText(input.reason, 200),
          authorityEpoch: newAuthorityEpoch,
        },
      });
      return { result: mandate, events: [ev] };
    });
  }

  createDeliberation(raw: CreateDeliberationInput, authorityEpoch: number): Deliberation {
    const input = CreateDeliberationInputSchema.parse(raw);
    const id = input.id ?? `dlb_${crypto.randomUUID()}`;
    const now = this.nowMs();

    return this.runInTx(() => {
      if (input.mandateId !== undefined) {
        const linked = this.db
          .prepare(`SELECT space_id FROM mandates WHERE id = ?`)
          .get(input.mandateId) as { space_id: string } | undefined;
        if (!linked || linked.space_id !== input.spaceId) {
          throw new Error("CrossSpaceLinkDenied: mandateId must belong to the same space");
        }
      }
      this.db
        .prepare(
          `INSERT INTO deliberations(
             id, space_id, mandate_id, question, chosen_option, rationale,
             rejected_options_json, assumptions_json, flip_conditions_json, evidence_quotes_json,
             status, authority_epoch, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
        )
        .run(
          id,
          input.spaceId,
          input.mandateId ?? null,
          input.question,
          input.chosenOption,
          input.rationale,
          JSON.stringify(input.rejectedOptions),
          JSON.stringify(input.assumptions),
          JSON.stringify(input.flipConditions),
          JSON.stringify(input.evidenceQuotes),
          authorityEpoch,
          now,
          now,
        );
      const dlb = mapDeliberationRow(
        this.db.prepare(`SELECT * FROM deliberations WHERE id = ?`).get(id) as unknown as DeliberationRow,
      );
      const ev = this.insertEventInTx({
        type: "deliberation.created",
        spaceId: dlb.spaceId,
        entityId: dlb.id,
        authorityEpoch,
        payload: { question: dlb.question, chosenOption: dlb.chosenOption, flipConditionCount: dlb.flipConditions.length },
      });
      return { result: dlb, events: [ev] };
    });
  }

  listDeliberations(spaceId?: string): Deliberation[] {
    const rows = (
      spaceId
        ? this.db.prepare(`SELECT * FROM deliberations WHERE space_id = ? ORDER BY created_at_ms ASC`).all(spaceId)
        : this.db.prepare(`SELECT * FROM deliberations ORDER BY created_at_ms ASC`).all()
    ) as unknown as DeliberationRow[];
    return rows.map(mapDeliberationRow);
  }

  getDeliberation(id: string): Deliberation | undefined {
    const row = this.db.prepare(`SELECT * FROM deliberations WHERE id = ?`).get(id) as DeliberationRow | undefined;
    return row ? mapDeliberationRow(row) : undefined;
  }

  flipDeliberation(
    id: string,
    raw: FlipDeliberationInput,
    newAuthorityEpoch: number,
  ): { deliberation: Deliberation; flippedMandate?: Mandate } | undefined {
    const input = FlipDeliberationInputSchema.parse(raw);
    const now = this.nowMs();
    return this.runInTx(() => {
      const existing = this.db.prepare(`SELECT * FROM deliberations WHERE id = ?`).get(id) as
        | DeliberationRow
        | undefined;
      if (!existing || existing.status !== "active") return { result: undefined, events: [] };

      const conditions = JSON.parse(existing.flip_conditions_json) as FlipCondition[];
      const target = conditions.find((c) => c.id === input.flipConditionId);
      if (!target) throw new Error(`FlipConditionNotFound: ${input.flipConditionId}`);
      target.triggered = true;
      target.triggeredAtMs = now;
      target.triggerEvidence = input.triggerEvidence;

      const upd = this.db
        .prepare(
          `UPDATE deliberations
           SET flip_conditions_json = ?, status = 'flipped', authority_epoch = ?, updated_at_ms = ?
           WHERE id = ? AND status = 'active'`,
        )
        .run(JSON.stringify(conditions), newAuthorityEpoch, now, id);
      if (Number(upd.changes) === 0) return { result: undefined, events: [] };

      const dlb = mapDeliberationRow(
        this.db.prepare(`SELECT * FROM deliberations WHERE id = ?`).get(id) as unknown as DeliberationRow,
      );
      const events: DaemonEvent[] = [
        this.insertEventInTx({
          type: "deliberation.flipped",
          spaceId: dlb.spaceId,
          entityId: dlb.id,
          authorityEpoch: newAuthorityEpoch,
          payload: {
            question: truncateEventText(dlb.question, 160),
            chosenOption: truncateEventText(dlb.chosenOption, 160),
            flipConditionId: input.flipConditionId,
            triggerEvidence: truncateEventText(input.triggerEvidence, 200),
            authorityEpoch: newAuthorityEpoch,
          },
        }),
      ];

      let flippedMandate: Mandate | undefined;
      if (input.flipLinkedMandate && dlb.mandateId) {
        const mRow = this.db
          .prepare(`SELECT * FROM mandates WHERE id = ? AND space_id = ?`)
          .get(dlb.mandateId, existing.space_id) as MandateRow | undefined;
        if (mRow) {
          this.db
            .prepare(
              `UPDATE mandates
               SET status = 'flipped', authority_epoch = ?, flipped_reason = ?, flipped_at_ms = ?, updated_at_ms = ?
               WHERE id = ? AND space_id = ?`,
            )
            .run(
              newAuthorityEpoch,
              `Deliberation ${dlb.id} flip: ${truncateEventText(input.triggerEvidence, 400)}`,
              now,
              now,
              dlb.mandateId,
              existing.space_id,
            );
          flippedMandate = mapMandateRow(
            this.db.prepare(`SELECT * FROM mandates WHERE id = ?`).get(dlb.mandateId) as unknown as MandateRow,
          );
          events.push(
            this.insertEventInTx({
              type: "mandate.flipped",
              spaceId: flippedMandate.spaceId,
              entityId: flippedMandate.id,
              authorityEpoch: newAuthorityEpoch,
              payload: {
                title: flippedMandate.title,
                reason: truncateEventText(flippedMandate.flippedReason ?? "", 200),
                authorityEpoch: newAuthorityEpoch,
              },
            }),
          );
        }
      }

      return { result: { deliberation: dlb, flippedMandate }, events };
    });
  }

  private txHelpers(): StoreTxHelpers {
    return { db: this.db, nowMs: this.nowMs, runInTx: (fn) => this.runInTx(fn), insertEventInTx: (p) => this.insertEventInTx(p) };
  }

  getSpendBudget(): SpendBudgetConfig { return readSpendBudget(this.db); }
  setSpendBudget(raw: SpendBudgetConfig): SpendBudgetConfig { return writeSpendBudget(this.db, raw); }
  recordSpend(raw: SpendRecord, authorityEpoch: number, opts?: { enforceBudget?: boolean; suppressEvent?: boolean }): SpendRecord { return insertSpendRecord(this.txHelpers(), raw, authorityEpoch, opts); }
  getSpendSummary(opts?: { spaceId?: string | null; utcDay?: string; scopedDaily?: boolean; excludeIsolatedRuns?: boolean }) { return querySpendSummary(this.db, this.nowMs, opts); }
  getDailySpendUsd(utcDay: string): number { return queryDailySpendUsd(this.db, utcDay); }
  getTaskSpendUsd(taskId: string): number { return queryTaskSpendUsd(this.db, taskId); }
  createSpendStore(getAuthorityEpoch: () => number): SpendPersistenceStore {
    return {
      getDailySpendUsd: (utcDay: string) => this.getDailySpendUsd(utcDay),
      getTaskSpendUsd: (taskId: string) => this.getTaskSpendUsd(taskId),
      recordSpend: (rec: SpendRecord) => { this.recordSpend(rec, getAuthorityEpoch(), { enforceBudget: false, suppressEvent: Boolean(rec.taskId?.startsWith("isolated_run:")) }); },
      getRecords: () => this.getSpendSummary().records,
    };
  }
  createCommitment(raw: CreateCommitmentInput, authorityEpoch: number): Commitment { return createCommitmentInDb(this.txHelpers(), raw, authorityEpoch); }
  listCommitments(spaceId?: string): Commitment[] { return listCommitmentsInDb(this.db, spaceId); }
  getCommitment(id: string): Commitment | undefined { return getCommitmentInDb(this.db, id); }
  updateCommitment(id: string, raw: UpdateCommitmentInput, authorityEpoch: number): Commitment | undefined { return updateCommitmentInDb(this.txHelpers(), id, raw, authorityEpoch); }
  recordChatTurn(input: Omit<ChatTurnRecord, "id" | "createdAtMs"> & { id?: string }): ChatTurnRecord { return recordChatTurnInDb(this.db, { ...input, createdAtMs: this.nowMs() }); }
  listChatTurns(spaceId: string, conversationId?: string, limit = 50): ChatTurnRecord[] { return listChatTurnsInDb(this.db, spaceId, conversationId, limit); }
  purgeCompartmentData(compartmentId: string, spaceId: string | null, opts?: { extraEntityIds?: readonly string[] }): PurgeDaemonCompartmentResult { return purgeDaemonCompartmentData(this.db, compartmentId, spaceId, opts); }
  isCompartmentShredded(compartmentId: string): boolean { return isDaemonCompartmentShreddedInDb(this.db, compartmentId); }
  trackCompartmentRecord(compartmentId: string, recordId: string): void { trackCompartmentRecordInDb(this.db, compartmentId, recordId, this.nowMs()); }
  listCompartmentRecords(compartmentId: string): string[] { return listCompartmentRecordsInDb(this.db, compartmentId); }
  removeCompartmentRecord(compartmentId: string, recordId: string): void { removeCompartmentRecordInDb(this.db, compartmentId, recordId); }
  clearCompartmentRecords(compartmentId: string): void { clearCompartmentRecordsInDb(this.db, compartmentId); }
  markPendingShredCompartment(compartmentId: string, spaceId: string | null, pendingRecordIds: readonly string[]) { return markPendingShredCompartmentInDb(this.db, compartmentId, spaceId, pendingRecordIds, this.nowMs()); }
  clearPendingShredCompartment(compartmentId: string): boolean { return clearPendingShredCompartmentInDb(this.db, compartmentId); }
  getPendingShredCompartment(compartmentId: string) { return getPendingShredCompartmentInDb(this.db, compartmentId); }
  listPendingShredCompartments() { return listPendingShredCompartmentsInDb(this.db); }
  listPendingShredCompartmentsForRecord(recordId: string) { return listPendingShredCompartmentsForRecordInDb(this.db, recordId); }

  close(): void {
    if (this.closed) return;
    this.db.close();
    this.closed = true;
  }
}
