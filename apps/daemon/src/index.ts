import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import {
  CognitiveRuntime,
  LivingSynthesisStore,
  TensionCardStore,
} from "../../../packages/cognition/src/index.ts";
import { Microkernel } from "../../../packages/kernel/src/index.ts";
import { MemoryProjectionStore } from "../../../packages/memory/src/index.ts";
import { createModelPort, type ModelPort } from "../../../packages/ports/src/model/index.ts";
import {
  CredentialVault,
  KekManager,
  OutputRedactor,
  PreSendSecretScanner,
} from "../../../packages/secrets/src/index.ts";
import { createAuthVerifier, isLoopbackHost, loadOrCreateLocalToken } from "./auth.ts";
import { createReadOnlyFolderSnapshotProvider } from "./folder-snapshot.ts";
import { createNodeHonoHandler } from "./http-bridge.ts";
import type { DaemonLockHandle } from "./lock.ts";
import { acquireDaemonLock } from "./lock.ts";
import { createDaemonRouter } from "./routes.ts";
import { DaemonStore } from "./store.ts";
import type { DaemonAuthContext, DaemonConfig, DaemonHandle, DaemonStartupReport, StartupPhase } from "./types.ts";
import { DAEMON_PORT_ID, HUMAN_PORT_ID, SYSTEM_AUDIT_COMPARTMENT } from "./types.ts";
import { WsHub } from "./ws-hub.ts";

export * from "./auth.ts";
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

  const dataDir = path.resolve(config.dataDir);
  fs.mkdirSync(dataDir, { recursive: true });
  const daemonLock: DaemonLockHandle = acquireDaemonLock(dataDir);
  const nowMs = () => config.clock?.wallNowMs() ?? Date.now();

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
  let synthesisStore: LivingSynthesisStore | null = null;
  let tensionStore: TensionCardStore | null = null;
  let wsHub: WsHub | null = null;
  let server: http.Server | null = null;
  const redactor = new OutputRedactor();
  const emptyRedactor = new OutputRedactor();
  const spaceRedactors = new Map<string, OutputRedactor>();
  const scanner = new PreSendSecretScanner();

  const clearAllRedactors = () => {
    redactor.clear();
    for (const r of spaceRedactors.values()) r.clear();
    spaceRedactors.clear();
  };

  const cleanupOnAbort = async () => {
    if (wsHub) await wsHub.closeAll().catch(() => {});
    if (server && server.listening) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    clearAllRedactors();
    tensionStore?.close();
    synthesisStore?.close();
    memoryStore?.close();
    kekManager?.close();
    vault?.close();
    store?.close();
    kernel?.close();
    daemonLock.release();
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

    const purgeCountersRef = { synthesisRows: 0, tensionCards: 0 };
    memoryStore = new MemoryProjectionStore({
      dbPath: path.join(dataDir, "cognition.sqlite"),
      nowMs,
      onPurgeCompartmentInTx: (cmpId) => {
        purgeCountersRef.synthesisRows = synthesisStore?.purgeCompartment(cmpId, { inExistingTx: true }) ?? 0;
        purgeCountersRef.tensionCards = tensionStore?.purgeCompartment(cmpId, { inExistingTx: true }) ?? 0;
      },
    });
    synthesisStore = new LivingSynthesisStore({ db: memoryStore.getDatabase() });
    tensionStore = new TensionCardStore({ db: memoryStore.getDatabase() });

    const activeKernelRef = kernel;
    const activeStoreRef = store;
    const cognitiveRuntime = new CognitiveRuntime({
      nowMs,
      onAuthorityFlip: (event) => {
        const newEpoch = activeKernelRef.bumpAuthorityEpoch(true);
        activeStoreRef.flipDeliberation(
          event.deliberationId,
          {
            flipConditionId: event.flipConditionId,
            triggerEvidence: event.triggerEvidence,
            flipLinkedMandate: true,
          },
          newEpoch,
        );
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
      scanner.setKnownSecrets(entries);
      for (const r of spaceRedactors.values()) r.clear();
      spaceRedactors.clear();
    };

    const getRedactorForAuth = (auth: DaemonAuthContext): OutputRedactor => {
      if (auth.isHuman && auth.spaceId === undefined) return redactor;
      if (auth.isHuman && typeof auth.spaceId === "string") {
        let scoped = spaceRedactors.get(auth.spaceId);
        if (!scoped && vault) {
          scoped = new OutputRedactor();
          scoped.replaceAll(vault.exportActiveRedactionEntries({ spaceId: auth.spaceId, includeGlobal: false }));
          spaceRedactors.set(auth.spaceId, scoped);
        }
        return scoped ?? emptyRedactor;
      }
      // Non-human / space-null principals receive zero vault-secret redaction oracle on HTTP/WS echo routes.
      return emptyRedactor;
    };

    vault = new CredentialVault({
      secretsDir: kekManager.secretsDir,
      nowMs,
      onChange: syncRedactor,
    });
    syncRedactor();

    const modelPort: ModelPort =
      config.modelPort ??
      createModelPort({
        models: config.models,
        budget: store.getSpendBudget(),
        spendStore: store.createSpendStore(() => activeKernelRef.getAuthorityEpoch()),
        nowMs,
      });

    const localToken = config.authenticator
      ? null
      : loadOrCreateLocalToken(kekManager.secretsDir, config.authToken);
    const authenticator = createAuthVerifier({
      expectedToken: localToken,
      customAuthenticator: config.authenticator,
    });

    const startupReport: DaemonStartupReport = {
      phases,
      chainValid: chainResult.valid,
      chainCount: chainResult.count,
      unlockedKekIds,
      reconciledEffects,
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

    wsHub = new WsHub({ store, authenticator, getRedactorForAuth });
    store.setEventListener((ev) => wsHub?.broadcast(ev));

    const app = createDaemonRouter({
      kernel,
      kekManager,
      vault,
      getRedactorForAuth,
      scanner,
      store,
      memoryStore,
      synthesisStore,
      tensionStore,
      cognitiveRuntime,
      folderSnapshotProvider,
      modelPort,
      hasInjectedModels: Boolean(config.models || config.modelPort),
      defaultModel: config.defaultModel,
      purgeCountersRef,
      authenticator,
      startupReport,
      syncRedactor,
      nowMs,
    });

    // Phase 5: Bind HTTP + WS transport ONLY after all Ring-0 & KEK checks succeed
    recordPhase("bind_transport");
    server = http.createServer(
      createNodeHonoHandler({
        app,
        bindHost: host,
        maxBodyBytes: config.maxBodyBytes,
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
        resolve();
      });
    });

    const addr = server.address() as AddressInfo;
    const boundPort = addr.port;
    const urlHost = host.includes(":") ? `[${host}]` : host;
    const url = `http://${urlHost}:${boundPort}`;
    const wsUrl = `ws://${urlHost}:${boundPort}/ws`;

    let closed = false;
    const activeKernel = kernel;
    const activeKek = kekManager;
    const activeVault = vault;
    const activeStore = store;
    const activeMemory = memoryStore;
    const activeSynthesis = synthesisStore;
    const activeTension = tensionStore;
    const activeWs = wsHub;
    const activeServer = server;

    return {
      host,
      port: boundPort,
      url,
      wsUrl,
      authToken: localToken,
      startupReport,
      kernel: activeKernel,
      kekManager: activeKek,
      vault: activeVault,
      redactor,
      scanner,
      store: activeStore,
      memoryStore: activeMemory,
      synthesisStore: activeSynthesis,
      tensionStore: activeTension,
      cognitiveRuntime,
      modelPort,
      createModelSpendStore() {
        return activeStore.createSpendStore(() => activeKernel.getAuthorityEpoch());
      },
      async close(): Promise<void> {
        if (closed) return;
        closed = true;
        await activeWs.closeAll();
        await new Promise<void>((resolve) => {
          activeServer.closeAllConnections?.();
          activeServer.close(() => resolve());
        });
        clearAllRedactors();
        activeTension.close();
        activeSynthesis.close();
        activeMemory.close();
        activeKek.close();
        activeVault.close();
        activeStore.close();
        activeKernel.close();
        daemonLock.release();
      },
    };
  } catch (err) {
    await cleanupOnAbort();
    throw err;
  }
}
