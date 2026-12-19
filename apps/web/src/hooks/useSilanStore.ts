import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { silanClient } from "@/api/silanClient";
import type {
  BotDisclosurePolicy,
  DaemonConnectionStatus,
  DaemonEffectSummary,
  DaemonSpaceBot,
  DaemonWorkstream,
  LifecycleState,
  MemoryScope,
  PrivacyAuditResponse,
  ProviderProbeOverview,
  RuntimeModelSettings,
  RuntimeModelSettingsResponse,
  SpendSummaryResponse,
  UpdateMemoryPayload,
} from "@/api/silanTypes";
import {
  runAddDeliberation,
  runCreateBot,
  runCreateSpace,
  runCreateSpaceNote,
  runDeleteConversation,
  runDeleteMemoryEntry,
  runDeleteSpaceNote,
  runEffectDecision,
  runLoginSession,
  runRecordMemory,
  runResolveConflict,
  runSaveModelSettings,
  runSetMemoryStatus,
  runShredCompartment,
  runToggleBotSpaceMount,
  runToggleCommitment,
  runUpdateMemoryEntry,
  runUpdateNoteBlocks,
} from "@/hooks/daemonActions";
import {
  hydrateFromDaemon,
  submitLiveBotLifecycle,
  submitLiveSpaceLifecycle,
  type DaemonSectionErrors,
} from "@/hooks/daemonHydrate";
import { applyPolicyToBot, buildFullDisclosurePolicy, mergeHydratedBots } from "@/hooks/storeDefaults";
import {
  MAIN_BRAIN_BOT,
  type ActionOutcome,
  type AuthSessionInfo,
  type BotRecord,
  type DaemonSyncState,
  type MemoryConflict,
  type NoteBlock,
  type PairedDeviceRecord,
  type SessionThreadSummary,
  type SpaceCommitment,
  type SpaceDeliberation,
  type SpaceItem,
  type SpaceNote,
  type VaultKeyRecord,
  type WhiteBoxMemory,
} from "@/types/domain";

export function useSilanStore() {
  const [daemonState, setDaemonState] = useState<DaemonSyncState>("connecting");
  const [daemonError, setDaemonError] = useState<string | null>(null);
  const [daemonStatus, setDaemonStatus] = useState<DaemonConnectionStatus>("offline");
  const [daemonVersion, setDaemonVersion] = useState<string | null>(null);
  const [authSession, setAuthSession] = useState<AuthSessionInfo | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);

  const [spaces, setSpaces] = useState<SpaceItem[]>([]);
  const [pinnedSpaceIds, setPinnedSpaceIds] = useState<Record<string, boolean>>({});
  const [notesBySpace, setNotesBySpace] = useState<Record<string, SpaceNote[]>>({});
  const [delibsBySpace, setDelibsBySpace] = useState<Record<string, SpaceDeliberation[]>>({});
  const [spaceBotsBySpace, setSpaceBotsBySpace] = useState<Record<string, DaemonSpaceBot[]>>({});
  const [workstreamsBySpace, setWorkstreamsBySpace] = useState<Record<string, DaemonWorkstream[]>>({});
  const [bots, setBots] = useState<BotRecord[]>([MAIN_BRAIN_BOT]);
  const [memories, setMemories] = useState<WhiteBoxMemory[]>([]);
  const [conflicts, setConflicts] = useState<MemoryConflict[]>([]);
  const [commitments, setCommitments] = useState<SpaceCommitment[]>([]);
  const [effects, setEffects] = useState<DaemonEffectSummary[]>([]);
  const [persistedThreads, setPersistedThreads] = useState<SessionThreadSummary[]>([]);
  const [vaultKeys, setVaultKeys] = useState<VaultKeyRecord[]>([]);
  const [pairedDevices, setPairedDevices] = useState<PairedDeviceRecord[]>([]);
  const [privacyAudit, setPrivacyAudit] = useState<PrivacyAuditResponse | null>(null);
  const [spendSummary, setSpendSummary] = useState<SpendSummaryResponse | null>(null);
  const [providerOverview, setProviderOverview] = useState<ProviderProbeOverview | null>(null);
  const [modelSettings, setModelSettings] = useState<RuntimeModelSettingsResponse | null>(null);
  const [sectionErrors, setSectionErrors] = useState<DaemonSectionErrors>({});

  const botsRef = useRef(bots);
  botsRef.current = bots;
  const botPolicyLatestRef = useRef<Record<string, BotDisclosurePolicy>>({});
  const botPolicyChainRef = useRef<Record<string, Promise<unknown>>>({});
  const botWriteEpochRef = useRef<Record<string, { epoch: number; policy: BotDisclosurePolicy }>>({});
  const epochCounterRef = useRef(0);
  const refreshSeqRef = useRef(0);
  const refreshInFlightRef = useRef(0);

  const clearAuthenticatedData = useCallback(() => {
    setAuthSession(null);
    setSpaces([]);
    setPinnedSpaceIds({});
    setNotesBySpace({});
    setDelibsBySpace({});
    setSpaceBotsBySpace({});
    setWorkstreamsBySpace({});
    botWriteEpochRef.current = {};
    botPolicyLatestRef.current = {};
    botPolicyChainRef.current = {};
    botsRef.current = [MAIN_BRAIN_BOT];
    setBots([MAIN_BRAIN_BOT]);
    setMemories([]);
    setConflicts([]);
    setCommitments([]);
    setEffects([]);
    setPersistedThreads([]);
    setVaultKeys([]);
    setPairedDevices([]);
    setPrivacyAudit(null);
    setSpendSummary(null);
    setProviderOverview(null);
    setModelSettings(null);
    setSectionErrors({});
    silanClient.resetCursor();
  }, []);

  const refreshFromDaemon = useCallback(async (): Promise<boolean> => {
    if (typeof window === "undefined" || typeof fetch === "undefined") return false;
    const mySeq = ++refreshSeqRef.current;
    const startEpoch = epochCounterRef.current;
    refreshInFlightRef.current += 1;
    try {
      const outcome = await hydrateFromDaemon(silanClient, MAIN_BRAIN_BOT);
      if (mySeq < refreshSeqRef.current) return outcome.state === "ready";
      if (outcome.state === "unauthenticated") {
        clearAuthenticatedData();
        setDaemonVersion(outcome.version);
        setDaemonState("unauthenticated");
        setDaemonError(null);
        setDaemonStatus("offline");
        return false;
      }
      if (outcome.state !== "ready") {
        setDaemonState(outcome.state);
        setDaemonError(outcome.error);
        setDaemonStatus(outcome.state === "offline" ? "offline" : "degraded");
        return false;
      }
      const snap = outcome.snapshot;
      const mergedBots = mergeHydratedBots(
        snap.bots,
        botWriteEpochRef.current,
        startEpoch,
        botPolicyChainRef.current,
      );
      botsRef.current = mergedBots;
      setDaemonState("ready");
      setDaemonError(null);
      setDaemonStatus((cur) => (cur === "offline" ? "connected" : cur));
      setDaemonVersion(snap.version);
      setAuthSession(snap.authSession);
      setLastSyncedAt(Date.now());
      setSpaces(snap.spaces);
      setNotesBySpace(snap.notesBySpace);
      setDelibsBySpace(snap.delibsBySpace);
      setSpaceBotsBySpace(snap.spaceBotsBySpace);
      setWorkstreamsBySpace(snap.workstreamsBySpace);
      setBots(mergedBots);
      setMemories(snap.memories);
      setConflicts(snap.conflicts);
      setCommitments(snap.commitments);
      setEffects(snap.effects);
      setPersistedThreads(snap.persistedThreads);
      setVaultKeys(snap.vaultKeys);
      setPairedDevices(snap.pairedDevices);
      setPrivacyAudit(snap.audit);
      setSpendSummary(snap.spendSummary);
      setProviderOverview(snap.providerOverview);
      setModelSettings(snap.modelSettings);
      setSectionErrors(snap.sectionErrors);
      setPinnedSpaceIds((cur) => {
        const next = { ...cur };
        for (const s of snap.spaces) {
          if (next[s.id] === undefined) next[s.id] = s.lifecycleState !== "archived";
        }
        return next;
      });
      return true;
    } finally {
      refreshInFlightRef.current = Math.max(0, refreshInFlightRef.current - 1);
    }
  }, [clearAuthenticatedData]);

  useEffect(() => {
    void refreshFromDaemon();
  }, [refreshFromDaemon]);

  useEffect(() => {
    silanClient.setOnUnauthorized(() => {
      if (refreshInFlightRef.current > 0) return;
      void refreshFromDaemon();
    });
    return () => {
      silanClient.setOnUnauthorized(undefined);
    };
  }, [refreshFromDaemon]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof fetch === "undefined") return;
    if (daemonState !== "ready") return;
    let disposed = false;
    let refreshTimer: number | null = null;

    const unsubscribe = silanClient.subscribeEvents(
      () => {
        if (refreshTimer) window.clearTimeout(refreshTimer);
        refreshTimer = window.setTimeout(() => {
          if (!disposed) void refreshFromDaemon();
        }, 260);
      },
      {
        onStatus: (s) => {
          if (!disposed) setDaemonStatus(s);
        },
        onAuthExpired: () => {
          if (!disposed && refreshInFlightRef.current === 0) void refreshFromDaemon();
        },
      },
    );

    return () => {
      disposed = true;
      if (refreshTimer) window.clearTimeout(refreshTimer);
      unsubscribe();
    };
  }, [daemonState, refreshFromDaemon]);

  const activeSpaces = useMemo(() => spaces.filter((s) => s.lifecycleState !== "archived"), [spaces]);
  const sidebarSpaces = useMemo(
    () => activeSpaces.filter((s) => pinnedSpaceIds[s.id] !== false),
    [activeSpaces, pinnedSpaceIds],
  );
  const activeCommitmentsCount = useMemo(() => commitments.filter((c) => !c.done).length, [commitments]);
  const pendingEffectsCount = useMemo(
    () => effects.filter((e) => e.state === "Proposed" || e.state === "Prepared").length,
    [effects],
  );
  const pendingNowCount = useMemo(
    () => activeCommitmentsCount + conflicts.length + pendingEffectsCount,
    [activeCommitmentsCount, conflicts.length, pendingEffectsCount],
  );

  const requireReady = (): { ok: false; message: string } | null =>
    daemonState === "ready" ? null : { ok: false, message: daemonError ?? "本地宿主未就绪，操作已中止" };

  const loginSession = useCallback(
    (token: string) => runLoginSession(silanClient, token, refreshFromDaemon),
    [refreshFromDaemon],
  );

  const logoutSession = useCallback(async (): Promise<ActionOutcome> => {
    try {
      await silanClient.logoutSession();
    } catch {
      /* always wipe local state */
    }
    refreshSeqRef.current += 1;
    clearAuthenticatedData();
    setDaemonState("unauthenticated");
    setDaemonStatus("offline");
    return { ok: true, message: "已注销安全会话" };
  }, [clearAuthenticatedData]);

  const updateNoteBlocks = useCallback(
    async (
      spaceId: string,
      noteId: string,
      blocks: NoteBlock[],
      expectedBaseRevision?: number,
    ): Promise<ActionOutcome<{ revision: number }>> => {
      const blocked = requireReady();
      if (blocked) return blocked;
      const existing = (notesBySpace[spaceId] ?? []).find((n) => n.id === noteId);
      return runUpdateNoteBlocks(silanClient, spaceId, noteId, existing, blocks, expectedBaseRevision, refreshFromDaemon);
    },
    [daemonState, daemonError, notesBySpace, refreshFromDaemon],
  );

  const createSpaceNote = useCallback(
    async (
      spaceId: string,
      title = "未命名动态笔记",
      initialBody = "在此记录你的核心想法或结论。",
    ): Promise<ActionOutcome<SpaceNote>> => {
      const blocked = requireReady();
      if (blocked) return blocked;
      return runCreateSpaceNote(
        silanClient,
        spaceId,
        title,
        initialBody,
        (mapped) =>
          setNotesBySpace((cur) => ({
            ...cur,
            [spaceId]: [mapped, ...(cur[spaceId] ?? []).filter((n) => n.id !== mapped.id)],
          })),
        refreshFromDaemon,
      );
    },
    [daemonState, daemonError, refreshFromDaemon],
  );

  const deleteSpaceNote = useCallback(
    async (spaceId: string, noteId: string) =>
      requireReady() ?? runDeleteSpaceNote(silanClient, spaceId, noteId, refreshFromDaemon),
    [daemonState, daemonError, refreshFromDaemon],
  );

  const addDeliberation = useCallback(
    async (spaceId: string, input: { chosen: string; rejected?: string; flipCondition: string }) =>
      requireReady() ?? runAddDeliberation(silanClient, spaceId, input, refreshFromDaemon),
    [daemonState, daemonError, refreshFromDaemon],
  );

  const createSpaceRecord = useCallback(
    async (input: { name: string; description?: string; mountedFolder?: string }) =>
      requireReady() ?? runCreateSpace(silanClient, input, refreshFromDaemon),
    [daemonState, daemonError, refreshFromDaemon],
  );

  const updateSpaceMountedFolders = useCallback(
    async (spaceId: string, mountedFolders: string[]): Promise<ActionOutcome> => {
      const blocked = requireReady();
      if (blocked) return blocked;
      try {
        await silanClient.updateSpace(spaceId, { mountedFolders });
        await refreshFromDaemon();
        return { ok: true, message: "已更新空间挂载目录" };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : "更新挂载目录失败" };
      }
    },
    [daemonState, daemonError, refreshFromDaemon],
  );

  const archiveOrWakeSpace = useCallback(
    async (spaceId: string, next: LifecycleState) =>
      requireReady() ?? submitLiveSpaceLifecycle(silanClient, spaceId, next, refreshFromDaemon),
    [daemonState, daemonError, refreshFromDaemon],
  );

  const createBotRecord = useCallback(
    async (input: { name: string; specialty: string; personaPrompt?: string }) =>
      requireReady() ?? runCreateBot(silanClient, input, refreshFromDaemon),
    [daemonState, daemonError, refreshFromDaemon],
  );

  const updateBotPolicy = useCallback(
    async (
      botId: string,
      patch: { shareWithBrain?: boolean; shareOwnPrivateInSpaces?: boolean; allowCrossSpaceRecall?: boolean },
    ): Promise<ActionOutcome> => {
      const blocked = requireReady();
      if (blocked) return blocked;
      const prev = botPolicyChainRef.current[botId] ?? Promise.resolve();
      const task = prev.catch(() => {}).then(async (): Promise<ActionOutcome> => {
        const current = botsRef.current.find((b) => b.id === botId);
        if (!current || current.isMainBrain) return { ok: false, message: "主脑策略不可修改" };
        const base = botPolicyLatestRef.current[botId] ?? buildFullDisclosurePolicy(current, {});
        const fullPolicy: BotDisclosurePolicy = {
          shareWithBrain: patch.shareWithBrain ?? base.shareWithBrain,
          shareOwnPrivateInSpaces: patch.shareOwnPrivateInSpaces ?? base.shareOwnPrivateInSpaces,
          allowCrossSpaceRecall: patch.allowCrossSpaceRecall ?? base.allowCrossSpaceRecall,
          maxDisclosureBits: base.maxDisclosureBits,
        };
        try {
          const res = await silanClient.updateBot(botId, { disclosurePolicy: fullPolicy });
          const confirmed = res.bot.disclosurePolicy;
          const nextEpoch = ++epochCounterRef.current;
          botPolicyLatestRef.current[botId] = confirmed;
          botWriteEpochRef.current[botId] = { epoch: nextEpoch, policy: confirmed };
          const updatedBots = botsRef.current.map((b) =>
            b.id === botId ? applyPolicyToBot(b, confirmed) : b,
          );
          botsRef.current = updatedBots;
          setBots(updatedBots);
          await refreshFromDaemon();
          return { ok: true, message: "披露边界已更新" };
        } catch (err) {
          return { ok: false, message: err instanceof Error ? err.message : "披露边界更新失败" };
        }
      });
      botPolicyChainRef.current[botId] = task;
      const outcome = await task;
      if (botPolicyChainRef.current[botId] === task) {
        delete botPolicyChainRef.current[botId];
        delete botPolicyLatestRef.current[botId];
      }
      return outcome;
    },
    [daemonState, daemonError, refreshFromDaemon],
  );

  const toggleBotSpaceMount = useCallback(
    async (botId: string, spaceId: string, currentlyMounted: boolean) =>
      requireReady() ?? runToggleBotSpaceMount(silanClient, botId, spaceId, currentlyMounted, refreshFromDaemon),
    [daemonState, daemonError, refreshFromDaemon],
  );

  const archiveOrWakeBot = useCallback(
    async (botId: string, next: LifecycleState) =>
      requireReady() ??
      (botId === "bot-silan"
        ? { ok: false, message: "主脑不可归档" }
        : submitLiveBotLifecycle(silanClient, botId, next, refreshFromDaemon)),
    [daemonState, daemonError, refreshFromDaemon],
  );

  const togglePinSpace = useCallback((spaceId: string) => {
    setPinnedSpaceIds((cur) => ({ ...cur, [spaceId]: cur[spaceId] === false }));
  }, []);

  const setMemoryStatus = useCallback(
    async (id: string, next: "active" | "archived") =>
      requireReady() ?? runSetMemoryStatus(silanClient, id, next, refreshFromDaemon),
    [daemonState, daemonError, refreshFromDaemon],
  );

  const updateMemoryEntry = useCallback(
    async (id: string, patch: UpdateMemoryPayload) =>
      requireReady() ?? runUpdateMemoryEntry(silanClient, id, patch, refreshFromDaemon),
    [daemonState, daemonError, refreshFromDaemon],
  );

  const deleteMemoryEntry = useCallback(
    async (id: string) => requireReady() ?? runDeleteMemoryEntry(silanClient, id, refreshFromDaemon),
    [daemonState, daemonError, refreshFromDaemon],
  );

  const decideEffect = useCallback(
    async (effectId: string, action: "authorize" | "cancel") =>
      requireReady() ?? runEffectDecision(silanClient, effectId, action, refreshFromDaemon),
    [daemonState, daemonError, refreshFromDaemon],
  );

  const saveModelSettings = useCallback(
    async (settings: RuntimeModelSettings) =>
      requireReady() ?? runSaveModelSettings(silanClient, settings, refreshFromDaemon),
    [daemonState, daemonError, refreshFromDaemon],
  );

  const deleteConversation = useCallback(
    async (thread: SessionThreadSummary) =>
      requireReady() ?? runDeleteConversation(silanClient, thread, refreshFromDaemon),
    [daemonState, daemonError, refreshFromDaemon],
  );

  const shredCompartment = useCallback(
    async (compartmentId: string) =>
      requireReady() ?? runShredCompartment(silanClient, compartmentId, refreshFromDaemon),
    [daemonState, daemonError, refreshFromDaemon],
  );

  const toggleCommitmentDone = useCallback(
    async (id: string) =>
      requireReady() ??
      runToggleCommitment(silanClient, commitments.find((c) => c.id === id), refreshFromDaemon),
    [commitments, daemonState, daemonError, refreshFromDaemon],
  );

  const resolveConflict = useCallback(
    async (conflict: MemoryConflict, action: "adopt" | "ignore") =>
      requireReady() ?? runResolveConflict(silanClient, conflict, action, refreshFromDaemon),
    [daemonState, daemonError, refreshFromDaemon],
  );

  const recordMemory = useCallback(
    async (params: {
      scope: MemoryScope;
      scopeLabel: string;
      quote: string;
      spaceId?: string | null;
      botId?: string | null;
    }) => requireReady() ?? runRecordMemory(silanClient, params, refreshFromDaemon),
    [daemonState, daemonError, refreshFromDaemon],
  );

  const isPersonaAllowedInSpace = useCallback(
    (personaId: string, spaceId: string | null): boolean => {
      if (personaId === "silan" || personaId === "bot-silan") return true;
      const bot = bots.find((b) => b.id === personaId || b.personaId === personaId);
      if (!bot) return false;
      if (bot.isMainBrain) return true;
      if (bot.lifecycleState === "archived") return false;
      if (!spaceId) return true;
      return bot.activeSpaceIds.includes(spaceId);
    },
    [bots],
  );

  return {
    daemonState,
    daemonError,
    daemonStatus,
    daemonVersion,
    authSession,
    lastSyncedAt,
    refreshFromDaemon,
    loginSession,
    logoutSession,
    spaces,
    activeSpaces,
    sidebarSpaces,
    pinnedSpaceIds,
    notesBySpace,
    delibsBySpace,
    spaceBotsBySpace,
    workstreamsBySpace,
    bots,
    memories,
    conflicts,
    commitments,
    effects,
    pendingEffectsCount,
    persistedThreads,
    activeCommitmentsCount,
    pendingNowCount,
    vaultKeys,
    pairedDevices,
    privacyAudit,
    spendSummary,
    providerOverview,
    modelSettings,
    sectionErrors,
    updateNoteBlocks,
    createSpaceNote,
    deleteSpaceNote,
    addDeliberation,
    createSpaceRecord,
    updateSpaceMountedFolders,
    archiveOrWakeSpace,
    togglePinSpace,
    createBotRecord,
    updateBotPolicy,
    toggleBotSpaceMount,
    archiveOrWakeBot,
    setMemoryStatus,
    updateMemoryEntry,
    deleteMemoryEntry,
    decideEffect,
    saveModelSettings,
    deleteConversation,
    shredCompartment,
    toggleCommitmentDone,
    resolveConflict,
    recordMemory,
    isPersonaAllowedInSpace,
  };
}
