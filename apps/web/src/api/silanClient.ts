/**
 * Ring-2 Thin Daemon Transport Layer (`apps/web/src/api/silanClient.ts`):
 * - Browser-pure HTTP + Cookie Session + single-use WS ticket adapter aligned with
 *   checked-in `apps/daemon` (`v0.4.0-web-live-backend`) routes and `packages/contracts` schemas.
 * - Zero SQLite / `node:*` imports.
 */

import { SilanCoreClient } from "./silanClientCore.ts";
import type {
  CreateDeliberationPayload,
  DaemonCommitment,
  DaemonDeliberation,
  DaemonEffectSummary,
  DaemonMemoryConflict,
  DaemonMemoryEntry,
  DaemonNote,
  DaemonNoteBlockKind,
  DaemonSearchHit,
  DaemonSecretMetadata,
  EffectStateContract,
  ImePairingGrantResponse,
  MemoryCallerMode,
  MemoryScope,
  PaginatedMemoriesResponse,
  PrivacyAuditResponse,
  ProviderProbeOverview,
  RuntimeModelSettings,
  RuntimeModelSettingsResponse,
  ShredCompartmentResponse,
  SpendSummaryResponse,
  UpdateMemoryPayload,
  UpsertMemoryPayload,
} from "./silanTypes.ts";

export { parseDaemonWsMessage, SilanApiError } from "./silanTransport.ts";
export type * from "./silanTypes.ts";

export class SilanDaemonClient extends SilanCoreClient {
  // --- Unified 5-Scope Memory, Paginated CRUD & Formalized Forgetting ---
  listMemories(opts?: {
    spaceId?: string;
    botId?: string;
    layer?: ("L0" | "L1" | "L2")[];
    scope?: MemoryScope[];
    callerMode?: MemoryCallerMode;
    allowCrossSpace?: boolean;
    includeArchived?: boolean;
    limit?: number;
    offset?: number;
  }) {
    const params = new URLSearchParams();
    if (opts?.spaceId) params.set("spaceId", opts.spaceId);
    if (opts?.botId) params.set("botId", opts.botId);
    if (opts?.layer?.length) params.set("layer", opts.layer.join(","));
    if (opts?.scope?.length) params.set("scope", opts.scope.join(","));
    if (opts?.callerMode) params.set("callerMode", opts.callerMode);
    if (opts?.allowCrossSpace) params.set("allowCrossSpace", "true");
    if (opts?.includeArchived) params.set("includeArchived", "true");
    if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
    if (opts?.offset !== undefined) params.set("offset", String(opts.offset));
    const q = params.toString();
    return this.request<PaginatedMemoriesResponse>("GET", `/api/memory${q ? `?${q}` : ""}`);
  }

  upsertMemory(payload: UpsertMemoryPayload) {
    return this.request<{ entry: DaemonMemoryEntry }>("POST", "/api/memory", payload);
  }

  updateMemory(memoryId: string, patch: UpdateMemoryPayload) {
    return this.request<{ entry: DaemonMemoryEntry; previousMemoryId: string }>(
      "PATCH",
      `/api/memory/${encodeURIComponent(memoryId)}`,
      patch,
    );
  }

  deleteMemory(memoryId: string) {
    return this.request<{ deleted: boolean; lineageId: string; deletedRevisions: number }>(
      "DELETE",
      `/api/memory/${encodeURIComponent(memoryId)}`,
    );
  }

  deleteMemorySuppression(suppressionId: string) {
    return this.request<{ deleted: boolean }>(
      "DELETE",
      `/api/memory/suppressions/${encodeURIComponent(suppressionId)}`,
    );
  }

  getMemoryWindow(payload?: {
    spaceId?: string | null;
    botId?: string | null;
    callerMode?: MemoryCallerMode;
    allowCrossSpace?: boolean;
    includeArchived?: boolean;
    contextWindowTokens?: number;
  }) {
    return this.request<{
      l0: { entries: DaemonMemoryEntry[]; text: string };
      l1: {
        items: { id: string; title: string; scope: string; spaceId?: string | null; botId?: string | null }[];
        text: string;
      };
    }>("POST", "/api/memory/window", {
      contextWindowTokens: payload?.contextWindowTokens ?? 128_000,
      callerMode: payload?.callerMode ?? "silan_brain",
      allowCrossSpace: payload?.allowCrossSpace ?? true,
      includeArchived: payload?.includeArchived ?? true,
      ...(payload?.spaceId !== undefined ? { spaceId: payload.spaceId } : {}),
      ...(payload?.botId !== undefined ? { botId: payload.botId } : {}),
    });
  }

  openMemory(memoryId: string, opts?: { includeArchived?: boolean; callerMode?: MemoryCallerMode }) {
    const params = new URLSearchParams({ allowCrossSpace: "true" });
    if (opts?.includeArchived) params.set("includeArchived", "true");
    if (opts?.callerMode) params.set("callerMode", opts.callerMode);
    return this.request<{ entry: DaemonMemoryEntry }>(
      "GET",
      `/api/memory/${encodeURIComponent(memoryId)}?${params.toString()}`,
    );
  }

  searchMemory(payload: {
    query: string;
    spaceId?: string | null;
    botId?: string | null;
    callerMode?: MemoryCallerMode;
    allowCrossSpace?: boolean;
    includeArchived?: boolean;
    limit?: number;
  }) {
    return this.request<{ hits: { entry: DaemonMemoryEntry; score: number }[] }>(
      "POST",
      "/api/memory/search",
      payload,
    );
  }

  archiveMemory(memoryId: string, reason?: string) {
    return this.request<{ entry: DaemonMemoryEntry }>(
      "POST",
      `/api/memory/${encodeURIComponent(memoryId)}/archive`,
      reason ? { reason } : {},
    );
  }

  wakeMemory(memoryId: string, reason?: string) {
    return this.request<{ entry: DaemonMemoryEntry }>(
      "POST",
      `/api/memory/${encodeURIComponent(memoryId)}/wake`,
      reason ? { reason } : {},
    );
  }

  listMemoryConflicts(spaceId?: string) {
    const q = spaceId ? `?spaceId=${encodeURIComponent(spaceId)}` : "";
    return this.request<{ conflicts: DaemonMemoryConflict[] }>("GET", `/api/memory/conflicts${q}`);
  }

  resolveMemoryConflict(candidateId: string, status: "resolved" | "dismissed") {
    return this.request<{ conflict: DaemonMemoryConflict }>(
      "POST",
      `/api/memory/conflicts/${encodeURIComponent(candidateId)}/resolve`,
      { status },
    );
  }

  // --- Living Notes, Deliberations, Commitments & Global Search ---
  listNotes(spaceId: string) {
    return this.request<{ notes: DaemonNote[] }>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/notes`,
    );
  }

  createNote(
    spaceId: string,
    payload: {
      title: string;
      blocks: { id?: string; kind: DaemonNoteBlockKind; headingLevel?: number; content: string }[];
      tags?: string[];
    },
  ) {
    return this.request<{ note: DaemonNote }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/notes`,
      payload,
    );
  }

  editNote(
    spaceId: string,
    noteId: string,
    payload: {
      baseRevision: number;
      title?: string;
      operations: (
        | { op: "update"; blockId: string; content: string }
        | {
            op: "insert";
            id?: string;
            afterBlockId?: string | null;
            kind: DaemonNoteBlockKind;
            headingLevel?: number;
            content: string;
          }
        | { op: "delete"; blockId: string }
      )[];
    },
  ) {
    return this.request<{ note: DaemonNote }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}/edits`,
      payload,
    );
  }

  deleteNote(spaceId: string, noteId: string) {
    return this.request<{
      deleted: boolean;
      noteId: string;
      spaceId: string;
      deletedBlocks: number;
      deletedMarginNotes: number;
    }>("DELETE", `/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}`);
  }

  listDeliberations(spaceId?: string) {
    const q = spaceId ? `?spaceId=${encodeURIComponent(spaceId)}` : "";
    return this.request<{ deliberations: DaemonDeliberation[] }>("GET", `/api/deliberations${q}`);
  }

  submitDeliberation(payload: CreateDeliberationPayload) {
    return this.request<{ deliberation: DaemonDeliberation }>("POST", "/api/deliberations", payload);
  }

  listCommitments(spaceId?: string) {
    const q = spaceId ? `?spaceId=${encodeURIComponent(spaceId)}` : "";
    return this.request<{ commitments: DaemonCommitment[] }>("GET", `/api/commitments${q}`);
  }

  updateCommitment(
    commitmentId: string,
    payload: { status?: DaemonCommitment["status"]; title?: string },
  ) {
    return this.request<{ commitment: DaemonCommitment }>(
      "PATCH",
      `/api/commitments/${encodeURIComponent(commitmentId)}`,
      payload,
    );
  }

  globalSearch(
    q: string,
    opts?:
      | string
      | null
      | {
          spaceId?: string | null;
          allowCrossSpace?: boolean;
          discloseCrossSpace?: boolean;
          includeArchived?: boolean;
        },
  ) {
    const params = new URLSearchParams({ q });
    if (typeof opts === "string") {
      params.set("spaceId", opts);
    } else if (opts) {
      if (opts.spaceId) params.set("spaceId", opts.spaceId);
      if (opts.allowCrossSpace) {
        params.set("allowCrossSpace", "true");
        if (opts.discloseCrossSpace !== false) {
          params.set("discloseCrossSpace", "true");
        }
      }
      if (opts.includeArchived) params.set("includeArchived", "true");
    }
    return this.request<{ hits: DaemonSearchHit[] }>("GET", `/api/search?${params.toString()}`);
  }

  // --- Effects, Runtime Model Settings, Secrets, IME Pairing, Privacy, Spend, Backup & Shred ---
  listEffects(opts?: { spaceId?: string; state?: EffectStateContract; limit?: number }) {
    const params = new URLSearchParams();
    if (opts?.spaceId) params.set("spaceId", opts.spaceId);
    if (opts?.state) params.set("state", opts.state);
    if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
    const q = params.toString();
    return this.request<{ effects: DaemonEffectSummary[] }>("GET", `/api/effects${q ? `?${q}` : ""}`);
  }

  authorizeEffect(effectId: string) {
    return this.request<{ effect: Record<string, unknown> | null }>(
      "POST",
      `/api/effects/${encodeURIComponent(effectId)}/authorize`,
      {},
    );
  }

  cancelEffect(effectId: string) {
    return this.request<{ released: boolean; state: EffectStateContract }>(
      "POST",
      `/api/effects/${encodeURIComponent(effectId)}/cancel`,
      {},
    );
  }

  getModelSettings() {
    return this.request<RuntimeModelSettingsResponse>("GET", "/api/settings/model");
  }

  updateModelSettings(payload: RuntimeModelSettings) {
    return this.request<RuntimeModelSettingsResponse>("PUT", "/api/settings/model", payload);
  }

  listSecrets(spaceId?: string | null) {
    const params = new URLSearchParams();
    if (spaceId) {
      params.set("spaceId", spaceId);
    } else {
      params.set("includeGlobal", "true");
    }
    return this.request<{ secrets: DaemonSecretMetadata[] }>("GET", `/api/secrets?${params.toString()}`);
  }

  storeSecret(payload: { name: string; value: string; kind?: string; spaceId?: string | null }) {
    return this.request<{ secret: DaemonSecretMetadata }>("POST", "/api/secrets", payload);
  }

  revokeSecret(secretId: string, callerSpaceId?: string | null) {
    const q = callerSpaceId ? `?callerSpaceId=${encodeURIComponent(callerSpaceId)}` : "";
    return this.request<{ secret: DaemonSecretMetadata }>(
      "DELETE",
      `/api/secrets/${encodeURIComponent(secretId)}${q}`,
    );
  }

  createImePairingToken(payload: {
    origin?: string;
    allowedSpaceIds: string[];
    deviceLabel?: string;
    ttlMs?: number;
  }) {
    return this.request<ImePairingGrantResponse>("POST", "/api/auth/pairing-token", payload);
  }

  getPrivacyAudit(limit = 50) {
    return this.request<PrivacyAuditResponse>("GET", `/api/privacy/audit?limit=${limit}`);
  }

  revokeDevice(deviceId: string) {
    return this.request<Record<string, unknown>>(
      "POST",
      `/api/privacy/devices/${encodeURIComponent(deviceId)}/revoke`,
      {},
    );
  }

  /** Irreversible Ring-0 physical cryptographic shred — ONLY invoked from Privacy Console. */
  shredCompartment(compartmentId: string) {
    return this.request<ShredCompartmentResponse>(
      "POST",
      `/api/compartments/${encodeURIComponent(compartmentId)}/shred`,
      {},
    );
  }

  downloadEncryptedBackup(payload: {
    passphrase: string;
    includeSecrets?: boolean;
    confirmIncludeSecrets?: boolean;
  }) {
    return this.requestBlob("POST", "/api/backup/download", {
      passphrase: payload.passphrase,
      includeSecrets: payload.includeSecrets === true,
      confirmIncludeSecrets: payload.confirmIncludeSecrets === true,
    });
  }

  probeProviders() {
    return this.request<ProviderProbeOverview>("GET", "/api/onboarding/probe");
  }

  getSpendSummary() {
    return this.request<SpendSummaryResponse>("GET", "/api/spend");
  }

  setSpendBudget(dailyLimitUsd: number, perTaskLimitUsd: number) {
    return this.request<{ budget: { dailyLimitUsd: number; perTaskLimitUsd: number } }>(
      "PUT",
      "/api/spend/budget",
      { dailyLimitUsd, perTaskLimitUsd },
    );
  }
}

export const silanClient = new SilanDaemonClient();
