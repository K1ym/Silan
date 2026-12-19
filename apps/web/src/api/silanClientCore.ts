/**
 * Core Space, Bot, Conversation History & Runtime Turn API methods (`SilanCoreClient`).
 * Split cleanly from `silanClient.ts` to keep every client module well below 600 LOC.
 */

import { SilanHttpBase } from "./silanTransport.ts";
import type {
  BotCapPreset,
  BotDirectTurnResponse,
  BotDisclosurePolicy,
  BotHarness,
  BulkLifecycleResult,
  ConversationSummary,
  DaemonBot,
  DaemonHealth,
  DaemonSpace,
  DaemonSpaceBot,
  DaemonWorkstream,
  PersistedBotTurn,
  PersistedSpaceTurn,
  QuickSummonResponse,
  RuntimeTextAttachmentInput,
  RuntimeTurnResponse,
  SpaceFileReadResponse,
  SpaceFilesListResponse,
} from "./silanTypes.ts";

export class SilanCoreClient extends SilanHttpBase {
  health() {
    return this.request<DaemonHealth>("GET", "/health");
  }

  // --- Spaces & Formalized Forgetting ---
  listSpaces(includeArchived = false) {
    return this.request<{ spaces: DaemonSpace[] }>(
      "GET",
      `/api/spaces${includeArchived ? "?includeArchived=true" : ""}`,
    );
  }

  createSpace(payload: {
    id?: string;
    name: string;
    description?: string;
    mountedFolders?: string[];
    isCodeSpace?: boolean;
    tags?: string[];
  }) {
    return this.request<{ space: DaemonSpace }>("POST", "/api/spaces", payload);
  }

  updateSpace(
    spaceId: string,
    payload: {
      name?: string;
      description?: string;
      mountedFolders?: string[];
      isCodeSpace?: boolean;
      tags?: string[];
    },
  ) {
    return this.request<{ space: DaemonSpace }>(
      "PATCH",
      `/api/spaces/${encodeURIComponent(spaceId)}`,
      payload,
    );
  }

  listSpaceFiles(spaceId: string, dirPath?: string) {
    const q = dirPath ? `?path=${encodeURIComponent(dirPath)}` : "";
    return this.request<SpaceFilesListResponse>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/files/list${q}`,
    );
  }

  readSpaceFile(spaceId: string, filePath: string) {
    return this.request<SpaceFileReadResponse>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/files/read?path=${encodeURIComponent(filePath)}`,
    );
  }

  quickSummon(payload: {
    mode: "rewrite" | "ask" | "clip_to_space";
    text: string;
    spaceId?: string;
    title?: string;
    locale?: "zh" | "en";
  }) {
    return this.request<QuickSummonResponse>("POST", "/api/quick-summon", payload);
  }

  archiveSpace(spaceId: string, reason?: string) {
    return this.request<{ space: DaemonSpace; archivedMemories: BulkLifecycleResult }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/archive`,
      reason ? { reason } : {},
    );
  }

  wakeSpace(spaceId: string, reason?: string) {
    return this.request<{ space: DaemonSpace; wokenMemories: BulkLifecycleResult }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/wake`,
      reason ? { reason } : {},
    );
  }

  // --- First-Class Bots & Bot Home 1v1 Direct Chat ---
  listBots(includeArchived = false) {
    return this.request<{ bots: DaemonBot[] }>(
      "GET",
      `/api/bots${includeArchived ? "?includeArchived=true" : ""}`,
    );
  }

  getBot(botId: string) {
    return this.request<{ bot: DaemonBot; spaces: DaemonSpaceBot[]; archivedMemoryCount?: number }>(
      "GET",
      `/api/bots/${encodeURIComponent(botId)}`,
    );
  }

  createBot(payload: {
    id?: string;
    name: string;
    handle?: string;
    description?: string;
    discipline?: string;
    personaPrompt: string;
    defaultHarness?: BotHarness;
    toolWhitelist?: string[];
    capPreset?: BotCapPreset;
    disclosurePolicy?: BotDisclosurePolicy;
    tags?: string[];
  }) {
    return this.request<{ bot: DaemonBot }>("POST", "/api/bots", payload);
  }

  updateBot(
    botId: string,
    payload: {
      name?: string;
      description?: string | null;
      discipline?: string | null;
      personaPrompt?: string;
      defaultHarness?: BotHarness;
      capPreset?: BotCapPreset;
      disclosurePolicy?: Partial<BotDisclosurePolicy>;
    },
  ) {
    return this.request<{ bot: DaemonBot }>(
      "PATCH",
      `/api/bots/${encodeURIComponent(botId)}`,
      payload,
    );
  }

  archiveBot(botId: string, reason?: string) {
    return this.request<{
      bot: DaemonBot;
      archivedMemories: BulkLifecycleResult;
      archivedBotInSpaceCount: number;
    }>("POST", `/api/bots/${encodeURIComponent(botId)}/archive`, reason ? { reason } : {});
  }

  wakeBot(botId: string, reason?: string) {
    return this.request<{
      bot: DaemonBot;
      wokenMemories: BulkLifecycleResult;
      wokenBotInSpaceCount: number;
    }>("POST", `/api/bots/${encodeURIComponent(botId)}/wake`, reason ? { reason } : {});
  }

  botDirectTurn(
    botId: string,
    payload: { prompt: string; conversationId?: string; includeArchived?: boolean; locale?: "zh" | "en" },
  ) {
    return this.request<BotDirectTurnResponse>(
      "POST",
      `/api/bots/${encodeURIComponent(botId)}/turn`,
      { ...payload, stream: false },
    );
  }

  // --- Persisted Conversations & Turns (Space & Bot 1v1) ---
  listSpaceConversations(spaceId: string) {
    return this.request<{ spaceId: string; conversations: ConversationSummary[] }>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/conversations`,
    );
  }

  listSpaceTurns(
    spaceId: string,
    opts?: { conversationId?: string; limit?: number; beforeMs?: number },
  ) {
    const params = new URLSearchParams();
    if (opts?.conversationId) params.set("conversationId", opts.conversationId);
    if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
    if (opts?.beforeMs !== undefined) params.set("beforeMs", String(opts.beforeMs));
    const q = params.toString();
    return this.request<{ spaceId: string; conversationId: string | null; turns: PersistedSpaceTurn[] }>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/turns${q ? `?${q}` : ""}`,
    );
  }

  deleteSpaceConversation(spaceId: string, conversationId: string) {
    return this.request<{
      deleted: boolean;
      spaceId: string;
      conversationId: string;
      deletedTurns: number;
    }>(
      "DELETE",
      `/api/spaces/${encodeURIComponent(spaceId)}/conversations/${encodeURIComponent(conversationId)}`,
    );
  }

  listBotConversations(botId: string) {
    return this.request<{ botId: string; conversations: ConversationSummary[] }>(
      "GET",
      `/api/bots/${encodeURIComponent(botId)}/conversations`,
    );
  }

  listBotTurns(
    botId: string,
    opts?: { conversationId?: string; limit?: number; beforeMs?: number },
  ) {
    const params = new URLSearchParams();
    if (opts?.conversationId) params.set("conversationId", opts.conversationId);
    if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
    if (opts?.beforeMs !== undefined) params.set("beforeMs", String(opts.beforeMs));
    const q = params.toString();
    return this.request<{ botId: string; conversationId: string | null; turns: PersistedBotTurn[] }>(
      "GET",
      `/api/bots/${encodeURIComponent(botId)}/turns${q ? `?${q}` : ""}`,
    );
  }

  deleteBotConversation(botId: string, conversationId: string) {
    return this.request<{
      deleted: boolean;
      botId: string;
      conversationId: string;
      deletedTurns: number;
    }>(
      "DELETE",
      `/api/bots/${encodeURIComponent(botId)}/conversations/${encodeURIComponent(conversationId)}`,
    );
  }

  // --- Space <-> Bot Mounting, Workstreams & Unified Runtime Turn ---
  listSpaceBots(spaceId: string) {
    return this.request<{ spaceBots: DaemonSpaceBot[] }>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/bots`,
    );
  }

  attachSpaceBot(spaceId: string, payload: { botId: string; roleLabel?: string; status?: "active" | "muted" }) {
    return this.request<{ spaceBot: DaemonSpaceBot }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/bots`,
      payload,
    );
  }

  detachSpaceBot(spaceId: string, botId: string) {
    return this.request<{ detached: boolean }>(
      "DELETE",
      `/api/spaces/${encodeURIComponent(spaceId)}/bots/${encodeURIComponent(botId)}`,
    );
  }

  listWorkstreams(spaceId: string, includeArchived = false) {
    return this.request<{ workstreams: DaemonWorkstream[] }>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/workstreams${includeArchived ? "?includeArchived=true" : ""}`,
    );
  }

  createWorkstream(
    spaceId: string,
    payload: { label: string; botId?: string | null; watchGlobs?: string[]; contractGlobs?: string[] },
  ) {
    return this.request<{ workstream: DaemonWorkstream }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/workstreams`,
      payload,
    );
  }

  archiveWorkstream(spaceId: string, bindingId: string) {
    return this.request<{ workstream: DaemonWorkstream }>(
      "DELETE",
      `/api/spaces/${encodeURIComponent(spaceId)}/workstreams/${encodeURIComponent(bindingId)}`,
    );
  }

  runtimeTurn(payload: {
    spaceId: string;
    prompt: string;
    conversationId?: string;
    targetBotId?: string;
    allowCrossSpace?: boolean;
    includeArchived?: boolean;
    hasAttachments?: boolean;
    attachments?: RuntimeTextAttachmentInput[];
    disclosedMemoryIds?: string[];
    disclosedCompartmentIds?: string[];
    locale?: "zh" | "en";
  }) {
    return this.request<RuntimeTurnResponse>("POST", "/api/runtime/turn", {
      ...payload,
      stream: false,
    });
  }
}
