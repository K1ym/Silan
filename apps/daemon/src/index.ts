import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import {
  CognitiveRuntime,
  CommitmentStore,
  createPreferenceRecorder,
  DeliberationSearchStore,
  LivingSynthesisStore,
  MarginNoteStore,
  TensionCardStore,
} from "../../../packages/cognition/src/index.ts";
import { Microkernel } from "../../../packages/kernel/src/index.ts";
import { MemoryProjectionStore } from "../../../packages/memory/src/index.ts";
import { NoteStore } from "../../../packages/notes/src/index.ts";
import { AudioMemoPort } from "../../../packages/ports/src/audio/index.ts";
import { WebClipperPort } from "../../../packages/ports/src/clipper/index.ts";
import { ImeEventInbox, ImePairingService } from "../../../packages/ports/src/ime/index.ts";
import { createModelPort, type ModelPort } from "../../../packages/ports/src/model/index.ts";
import {
  CredentialVault,
  KekManager,
  OutputRedactor,
  PreSendSecretScanner,
} from "../../../packages/secrets/src/index.ts";
import { createAuthVerifier, createSessionAwareAuthenticator, isLoopbackHost, loadOrCreateLocalToken } from "./auth.ts";
import { createReadOnlyFolderSnapshotProvider } from "./folder-snapshot.ts";
import { createNodeHonoHandler, normalizeOriginConfig } from "./http-bridge.ts";
import type { DaemonLockHandle } from "./lock.ts";
import { acquireDaemonLock } from "./lock.ts";
import { recoverPendingShredsOnStartup } from "./isolated-cascade.ts";
import { deriveActorId, executeCompartmentShred, type CognitionPurgeCounters } from "./route-helpers.ts";
import { initPreferenceSampleSetsSchema, purgeCompartmentPreferenceSampleSetsInTx } from "./routes-cognition-v03.ts";
import { createDaemonRouter } from "./routes.ts";
import { BrowserSessionManager } from "./session-auth.ts";
import {
  hydrateRuntimeModelSettings,
  readEffectiveRuntimeModelSettings,
} from "./store-settings.ts";
import { DaemonStore } from "./store.ts";
import type { DaemonAuthContext, DaemonAuthRequest, DaemonConfig, DaemonHandle, DaemonRouterDeps, DaemonStartupReport, StartupPhase } from "./types.ts";
import { DAEMON_PORT_ID, HUMAN_PORT_ID, SYSTEM_AUDIT_COMPARTMENT } from "./types.ts";
import { WsHub } from "./ws-hub.ts";

export * from "./auth.ts";
export * from "./http-bridge.ts";
export * from "./session-auth.ts";
export * from "./store.ts";
export * from "./types.ts";

function registerDaemonPorts(kernel: Microkernel): void {
  kernel.registerPort({
    id: HUMAN_PORT_ID,
    kind: "human",
    trusted: true,
    externalEgress: false,
    physicalCeiling: "pure_read",
    allowedProvenance: ["stated", "verified"],
  });
  kernel.registerPort({
    id: DAEMON_PORT_ID,
    kind: "deterministic",
    trusted: true,
    externalEgress: false,
    physicalCeiling: "reversible",
    allowedProvenance: ["stated", "verified", "claimed", "inferred"],
  });
}

/**
 * Single-authoritative Silan Daemon host (Hono HTTP + ws).
 * Enforces strict startup sequence:
 *   1. Open Ring-0 (schema v2)
 *   2. Unlock persisted 0600 KEKs into Ring-0
 *   3. validateChain() (fail-closed before port bind)
 *   4. reconcileFileEffects()
 *   5. Bind HTTP/WS listener (loopback-only by default, authenticated)
 */
export async function createDaemon(config: DaemonConfig): Promise<DaemonHandle> {
  const host = config.host ?? "127.0.0.1";
  const requestedPort = config.port ?? 4731;
  if (!isLoopbackHost(host) && !config.allowNonLoopback) {
    throw new Error(
      `NonLoopbackBindRefused: refusing to bind '${host}' without allowNonLoopback: true`,
    );
  }
  if (!isLoopbackHost(host) && !config.authToken && !config.authenticator) {
    throw new Error(
      `NonLoopbackAuthRequired: non-loopback bind requires explicit authToken or authenticator`,
    );
  }

  const originConfig = normalizeOriginConfig({
    trustedProxies: config.trustedProxies,
    publicOrigin: config.publicOrigin,
    allowedOrigins: config.allowedOrigins,
  });

  const dataDir = path.resolve(config.dataDir);
  fs.mkdirSync(dataDir, { recursive: true });
  const daemonLock: DaemonLockHandle = acquireDaemonLock(dataDir);
  const nowMs = () => config.clock?.wallNowMs() ?? Date.now();
  const sessionManager = new BrowserSessionManager({ nowMs });

  const phases: StartupPhase[] = [];
  const recordPhase = (phase: StartupPhase) => {
    phases.push(phase);
    config.onStartupPhase?.(phase);
  };

  let kernel: Microkernel | null = null;
  let kekManager: KekManager | null = null;
  let vault: CredentialVault | null = null;
  let store: DaemonStore | null = null;
  let memoryStore: MemoryProjectionStore | null = null;
  let noteStore: NoteStore | null = null;
  let commitmentStore: CommitmentStore | null = null;
  let marginNoteStore: MarginNoteStore | null = null;
  let deliberationSearchStore: DeliberationSearchStore | null = null;
  let synthesisStore: LivingSynthesisStore | null = null;
  let tensionStore: TensionCardStore | null = null;
  let imePairing: ImePairingService | null = null;
  let imeInbox: ImeEventInbox | null = null;
  let clipperPort: WebClipperPort | null = null;
  let wsHub: WsHub | null = null;
  let server: http.Server | null = null;
  const redactor = new OutputRedactor();
  const globalRedactor = new OutputRedactor();
  const emptyRedactor = new OutputRedactor();
  const spaceRedactors = new Map<string, OutputRedactor>();
  const activeIsolatedRunAborts = new Map<string, AbortController>();
  const scanner = new PreSendSecretScanner();

  const clearAllRedactors = () => {
    redactor.clear(); globalRedactor.clear();
    for (const r of spaceRedactors.values()) r.clear();
    spaceRedactors.clear();
  };

  const closeAllStores = () => {
    clearAllRedactors();
    sessionManager.clear();
    clipperPort?.close();
    imeInbox?.close();
    imePairing?.close();
    deliberationSearchStore?.close();
    marginNoteStore?.close();
    commitmentStore?.close();
    noteStore?.close();
    tensionStore?.close();
    synthesisStore?.close();
    memoryStore?.close();
    kekManager?.close();
    vault?.close();
    store?.close();
    kernel?.close();
    daemonLock.release();
  };

  const cleanupOnAbort = async () => {
    for (const ctrl of activeIsolatedRunAborts.values()) ctrl.abort(new Error("DaemonShuttingDown"));
    activeIsolatedRunAborts.clear();
    if (wsHub) await wsHub.closeAll().catch(() => {});
    if (server && server.listening) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    closeAllStores();
  };

  try {
    // Phase 1: Open Ring-0 Microkernel (schema v2)
    recordPhase("open_kernel");
    kernel = new Microkernel({
      ...config.kernelConfig,
      dir: dataDir,
      clock: config.clock,
    });
    registerDaemonPorts(kernel);

    // Phase 2: Unlock persistent 0600 KEKs into Ring-0
    recordPhase("unlock_kek");
    kekManager = new KekManager({
      dataDir,
      passphrase: config.kekPassphrase,
      masterKey: config.kekMasterKey,
      defaultTtlMs: config.kekTtlMs,
      nowMs,
    });
    const { unlockedKekIds } = kekManager.unlockIntoKernel(kernel, {
      ttlMs: config.kekTtlMs,
      ensureCompartments: [SYSTEM_AUDIT_COMPARTMENT],
    });

    // Phase 3: Validate Ring-0 hash chain (fail closed — never bind transport on corrupt chain)
    recordPhase("validate_chain");
    const chainResult = kernel.validateChain();
    if (!chainResult.valid) {
      throw new Error(`ChainValidationFailed: brokenAt=${chainResult.brokenAt ?? "unknown"}`);
    }

    // Phase 4: Reconcile any in-flight Ring-0 file effects before accepting requests
    recordPhase("reconcile_file_effects");
    const reconciledEffects = kernel.reconcileFileEffects({
      auditCompartment: SYSTEM_AUDIT_COMPARTMENT,
      auditPortId: DAEMON_PORT_ID,
    });

    // Initialize DaemonStore, Ring-1.5 Projection Stores, CognitiveRuntime, ModelPort, Vault & Auth
    store = new DaemonStore({
      dataDir,
      nowMs,
      initialBudget: config.spendBudget,
    });

    const purgeCountersRef: CognitionPurgeCounters = {
      synthesisRows: 0,
      tensionCards: 0,
      notes: 0,
      noteBlocks: 0,
      ledgerCommitments: 0,
      marginNotes: 0,
      deliberationDocs: 0,
      preferenceSampleSets: 0,
    };
    memoryStore = new MemoryProjectionStore({
      dbPath: path.join(dataDir, "cognition.sqlite"),
      nowMs,
      onPurgeCompartmentInTx: (cmpId, db) => {
        purgeCountersRef.synthesisRows = synthesisStore?.purgeCompartment(cmpId, { inExistingTx: true }) ?? 0;
        purgeCountersRef.tensionCards = tensionStore?.purgeCompartment(cmpId, { inExistingTx: true }) ?? 0;
        const nRes = noteStore?.purgeCompartmentNotes(cmpId, { inExistingTx: true });
        purgeCountersRef.notes = nRes?.deletedNotes ?? 0;
        purgeCountersRef.noteBlocks = nRes?.deletedBlocks ?? 0;
        const cRes = commitmentStore?.purgeCompartmentCommitments(cmpId, { inExistingTx: true });
        purgeCountersRef.ledgerCommitments = cRes?.deletedCommitments ?? 0;
        const mRes = marginNoteStore?.purgeCompartmentMarginNotes(cmpId, { inExistingTx: true });
        purgeCountersRef.marginNotes = mRes?.deletedMarginNotes ?? 0;
        purgeCountersRef.deliberationDocs = deliberationSearchStore?.purgeCompartment(cmpId, { inExistingTx: true }) ?? 0;
        purgeCountersRef.preferenceSampleSets = purgeCompartmentPreferenceSampleSetsInTx(db, cmpId);
      },
    });
    const cognitionDb = memoryStore.getDatabase();
    initPreferenceSampleSetsSchema(cognitionDb);
    synthesisStore = new LivingSynthesisStore({ db: cognitionDb });
    tensionStore = new TensionCardStore({ db: cognitionDb });
    noteStore = new NoteStore({ db: cognitionDb, nowMs });
    commitmentStore = new CommitmentStore({ db: cognitionDb, nowMs });
    const activeStoreRef = store;
    marginNoteStore = new MarginNoteStore({
      db: cognitionDb,
      nowMs,
      dailyBudgetUsd: store.getSpendBudget().dailyLimitUsd,
      getDailyBudgetUsd: () => activeStoreRef.getSpendBudget().dailyLimitUsd,
    });
    deliberationSearchStore = new DeliberationSearchStore({ db: cognitionDb });

    // Backfill existing deliberations & legacy daemon commitments into Ring-1.5 FTS5 indexes
    for (const sp of store.listSpaces({ includeArchived: true })) {
      for (const dlb of store.listDeliberations(sp.id)) deliberationSearchStore.indexDeliberation(dlb, sp.compartmentId);
      for (const c of store.listCommitments(sp.id)) {
        if (!commitmentStore.getCommitment(c.id)) {
          commitmentStore.createCommitment({ ...c, compartmentId: sp.compartmentId, nowMs: c.createdAtMs });
        }
      }
    }

    const activeKernelRef = kernel;
    const activeDelibSearchRef = deliberationSearchStore;
    const cognitiveRuntime = new CognitiveRuntime({
      nowMs,
      onAuthorityFlip: (event) => {
        if (!event.allowAuthorityEpochBump) return null;
        const currentDlb = activeStoreRef.getDeliberation(event.deliberationId);
        if (!currentDlb || currentDlb.status !== "active") return null;
        if (!currentDlb.flipConditions.some((fc) => fc.id === event.flipConditionId)) return null;
        const rawEv = event.triggerEvidence.trim();
        const safeEv = rawEv.length <= 1000 ? rawEv : `${rawEv.slice(0, 997)}...`;
        if (!safeEv) return null;
        const newEpoch = activeKernelRef.bumpAuthorityEpoch(true);
        const flipped = activeStoreRef.flipDeliberation(
          event.deliberationId,
          { flipConditionId: event.flipConditionId, triggerEvidence: safeEv, flipLinkedMandate: true },
          newEpoch,
        );
        if (!flipped) return null;
        const sp = activeStoreRef.getSpace(flipped.deliberation.spaceId);
        if (sp) activeDelibSearchRef.indexDeliberation(flipped.deliberation, sp.compartmentId);
        return newEpoch;
      },
    });

    const folderSnapshotProvider = createReadOnlyFolderSnapshotProvider({
      secretsDir: kekManager.secretsDir,
      preimageDir: path.join(dataDir, "preimages"),
      kernelDir: dataDir,
    });

    const syncRedactor = () => {
      if (!vault) return;
      const entries = vault.exportActiveRedactionEntries();
      redactor.replaceAll(entries);
      globalRedactor.replaceAll(vault.exportActiveRedactionEntries({ spaceId: null }));
      scanner.setKnownSecrets(entries);
      for (const r of spaceRedactors.values()) r.clear();
      spaceRedactors.clear();
    };

    const getRedactorForAuth = (auth: DaemonAuthContext): OutputRedactor => {
      if (auth.isHuman && auth.spaceId === undefined) return redactor;
      if (auth.isHuman && auth.spaceId === null) return globalRedactor;
      if (auth.isHuman && typeof auth.spaceId === "string") {
        let scoped = spaceRedactors.get(auth.spaceId);
        if (!scoped && vault) {
          scoped = new OutputRedactor();
          scoped.replaceAll(vault.exportActiveRedactionEntries({ spaceId: auth.spaceId, includeGlobal: false }));
          spaceRedactors.set(auth.spaceId, scoped);
        }
        return scoped ?? emptyRedactor;
      }
      return emptyRedactor;
    };

    vault = new CredentialVault({
      secretsDir: kekManager.secretsDir,
      nowMs,
      onChange: syncRedactor,
    });
    syncRedactor();

    const baseSpendStore = store.createSpendStore(() => activeKernelRef.getAuthorityEpoch());
    const spendPersistence = {
      ...baseSpendStore,
      recordSpend: (record: Parameters<NonNullable<typeof baseSpendStore.recordSpend>>[0]) => {
        activeStoreRef.recordSpend(record, activeKernelRef.getAuthorityEpoch(), {
          enforceBudget: false,
          suppressEvent: Boolean(record.taskId?.startsWith("isolated_run:")),
        });
      },
    };
    const modelPort: ModelPort =
      config.modelPort ??
      createModelPort({
        models: config.models,
        budget: store.getSpendBudget(),
        spendStore: spendPersistence,
        nowMs,
      });

    const localToken = config.authenticator
      ? null
      : loadOrCreateLocalToken(kekManager.secretsDir, config.authToken);
    const baseAuthenticator = createAuthVerifier({
      expectedToken: localToken,
      customAuthenticator: config.authenticator,
    });
    const authenticator = createSessionAwareAuthenticator(baseAuthenticator, sessionManager);

    // Startup-bound preference sample recorder (F-01.09): derives verified human caller strictly from bound authenticator.
    const preferenceRecorder = createPreferenceRecorder<DaemonAuthRequest>({
      authenticator: async (creds) => {
        const auth = await authenticator(creds);
        return {
          ok: auth.ok === true,
          actorId: deriveActorId(auth),
          principal: auth.principal ?? "unknown",
          isHuman: auth.isHuman === true,
          allowedSpaceIds: auth.spaceId ? [auth.spaceId] : null,
        };
      },
      memoryStore,
      nowMs,
    });

    // silan-ime M5 Pairing + Tier-B Inbox, SSRF-Safe WebClipper & Pluggable AudioMemoPort
    imePairing = new ImePairingService({
      dbPath: path.join(dataDir, "ime.sqlite"),
      kernel,
      nowMs,
      accessTokenTtlMs: config.imeAccessTokenTtlMs,
      rollingRenewalTtlMs: config.imeRollingRenewalTtlMs,
    });
    clipperPort = new WebClipperPort({
      dbPath: path.join(dataDir, "clipper.sqlite"),
      dnsLookup: config.clipperDnsLookup,
      transport: config.clipperTransport,
      nowMs,
    });
    const audioPort = new AudioMemoPort({
      provider: config.asrProvider ?? null,
      nowMs,
    });
    const activeKekRef = kekManager;
    const activeVaultRef = vault;
    const activeMemRef = memoryStore;
    const activeClipperRef = clipperPort;
    const runShredForCompartment = (cmpId: string) =>
      executeCompartmentShred({
        kernel: activeKernelRef,
        kekManager: activeKekRef,
        vault: activeVaultRef,
        store: activeStoreRef,
        memoryStore: activeMemRef,
        cognitiveRuntime,
        imeInbox: imeInbox ?? undefined,
        clipperPort: activeClipperRef,
        purgeCountersRef,
        compartmentId: cmpId,
        activeIsolatedRunAborts,
      });
    imeInbox = new ImeEventInbox({
      db: imePairing.getDatabase(),
      pairingService: imePairing,
      scanner,
      nowMs,
      onShredCompartmentHandlesImePurge: true,
      onShredCompartment: (cmpId) => { runShredForCompartment(cmpId); },
    });

    // R3-NB-3 + Wave B3 startup recovery: complete pending child `cmp_isolated_*` shreds FIRST, then parents.
    const deferredPendingShreds = recoverPendingShredsOnStartup({ kernel, kekManager, store, activeIsolatedRunAborts, nowMs }, runShredForCompartment);

    const startupReport: DaemonStartupReport = {
      phases,
      chainValid: chainResult.valid,
      chainCount: chainResult.count,
      unlockedKekIds,
      reconciledEffects,
      ...(deferredPendingShreds.length > 0 ? { deferredPendingShreds } : {}),
    };

    // Record reconciled effects and daemon startup in monotonic event log
    const currentEpoch = kernel.getAuthorityEpoch();
    for (const rec of reconciledEffects) {
      store.emitEvent({
        type: "effect.reconciled",
        entityId: rec.effectId,
        authorityEpoch: currentEpoch,
        payload: { state: rec.state, outcomeDetail: rec.outcomeDetail },
      });
    }
    store.emitEvent({
      type: "daemon.started",
      authorityEpoch: currentEpoch,
      payload: {
        chainCount: chainResult.count,
        unlockedKekCount: unlockedKekIds.length,
        reconciledCount: reconciledEffects.length,
      },
    });

    wsHub = new WsHub({ store, authenticator, getRedactorForAuth, sessionManager, bindHost: host, ...originConfig });
    store.setEventListener((ev) => wsHub?.broadcast(ev));

    let boundPort = requestedPort;
    const routerDeps: DaemonRouterDeps = {
      dataDir,
      daemonHost: host,
      getDaemonPort: () => boundPort,
      kernel,
      kekManager,
      vault,
      getRedactorForAuth,
      redactor,
      scanner,
      store,
      memoryStore,
      noteStore,
      commitmentStore,
      marginNoteStore,
      deliberationSearchStore,
      preferenceRecorder,
      synthesisStore,
      tensionStore,
      cognitiveRuntime,
      imePairing,
      imeInbox,
      clipperPort,
      audioPort,
      folderSnapshotProvider,
      modelPort,
      hasInjectedModels: Boolean(config.models || config.modelPort),
      initialDefaultModel: config.defaultModel,
      defaultModel: config.defaultModel,
      getRuntimeModelSettings: () =>
        readEffectiveRuntimeModelSettings(activeStoreRef.getDatabase(), modelPort, {
          daemonHost: host,
          daemonPort: boundPort,
        }),
      purgeCountersRef,
      activeIsolatedRunAborts,
      authenticator,
      baseAuthenticator,
      sessionManager,
      allowedOrigins: originConfig.allowedOrigins,
      webDistDir: config.webDistDir,
      startupReport,
      syncRedactor,
      nowMs,
    };
    const app = createDaemonRouter(routerDeps);

    // Phase 5: Bind HTTP + WS transport ONLY after all Ring-0 & KEK checks succeed
    recordPhase("bind_transport");
    server = http.createServer(
      createNodeHonoHandler({
        app,
        bindHost: host,
        maxBodyBytes: config.maxBodyBytes,
        ...originConfig,
      }),
    );
    server.on("upgrade", (req, socket, head) => {
      wsHub!.handleUpgrade(req, socket, head);
    });

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => reject(err);
      server!.once("error", onError);
      server!.listen(requestedPort, host, () => {
        server!.off("error", onError);
        try {
          boundPort = (server!.address() as AddressInfo).port;
          const hydratedModel = hydrateRuntimeModelSettings(activeStoreRef.getDatabase(), modelPort, config.defaultModel, {
            daemonHost: host,
            daemonPort: boundPort,
          });
          routerDeps.defaultModel = hydratedModel.activeDefaultModel;
          if (hydratedModel.skippedGateways.length > 0) {
            startupReport.skippedGateways = hydratedModel.skippedGateways;
          }
          resolve();
        } catch (err) {
          reject(err);
        }
      });
    });

    const urlHost = host.includes(":") ? `[${host}]` : host;
    const url = `http://${urlHost}:${boundPort}`;
    const wsUrl = `ws://${urlHost}:${boundPort}/ws`;

    let closed = false;
    const activeWs = wsHub;
    const activeServer = server;

    return {
      host,
      port: boundPort,
      url,
      wsUrl,
      authToken: localToken,
      startupReport,
      kernel,
      kekManager,
      vault,
      redactor,
      scanner,
      store,
      memoryStore,
      noteStore,
      commitmentStore,
      marginNoteStore,
      deliberationSearchStore,
      preferenceRecorder,
      synthesisStore,
      tensionStore,
      cognitiveRuntime,
      imePairing,
      imeInbox,
      clipperPort,
      audioPort,
      modelPort,
      createModelSpendStore() {
        return activeStoreRef.createSpendStore(() => activeKernelRef.getAuthorityEpoch());
      },
      async close(): Promise<void> {
        if (closed) return;
        closed = true;
        for (const ctrl of activeIsolatedRunAborts.values()) ctrl.abort(new Error("DaemonShuttingDown"));
        activeIsolatedRunAborts.clear();
        await activeWs.closeAll();
        await new Promise<void>((resolve) => {
          activeServer.closeAllConnections?.();
          activeServer.close(() => resolve());
        });
        closeAllStores();
      },
    };
  } catch (err) {
    await cleanupOnAbort();
    throw err;
  }
}
