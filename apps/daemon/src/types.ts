import type { Models } from "@earendil-works/pi-ai";
import type {
  CognitiveRuntime,
  LivingSynthesisStore,
  TensionCardStore,
} from "../../../packages/cognition/src/index.ts";
import type { SpendBudgetConfig } from "../../../packages/contracts/src/index.ts";
import type { ClockSource, EffectState, KernelConfig, Microkernel } from "../../../packages/kernel/src/index.ts";
import type { MemoryProjectionStore } from "../../../packages/memory/src/index.ts";
import type { ModelPort, SpendPersistenceStore } from "../../../packages/ports/src/model/index.ts";
import type {
  CredentialVault,
  KekManager,
  OutputRedactor,
  PreSendSecretScanner,
} from "../../../packages/secrets/src/index.ts";
import type { DaemonStore } from "./store.ts";

export type StartupPhase =
  | "open_kernel"
  | "unlock_kek"
  | "validate_chain"
  | "reconcile_file_effects"
  | "bind_transport";

export interface DaemonAuthContext {
  ok: boolean;
  principal?: string;
  isHuman?: boolean;
  /** Optional server-bound space scope restricting non-human or scoped principals to one space. */
  spaceId?: string | null;
}

export type DaemonAuthenticator = (req: {
  authorization?: string;
  tokenHeader?: string;
  url: URL;
  method?: string;
}) => Promise<DaemonAuthContext> | DaemonAuthContext;

export interface DaemonDefaultModelConfig {
  provider: string;
  modelId: string;
}

export interface DaemonConfig {
  dataDir: string;
  /** Defaults to "127.0.0.1". Non-loopback binds require allowNonLoopback: true. */
  host?: string;
  allowNonLoopback?: boolean;
  /** Defaults to 4731. Pass 0 for an OS-assigned ephemeral port. */
  port?: number;
  /** Optional explicit bearer token (>= 16 chars). If omitted and no authenticator is passed, uses a 0600 local token. */
  authToken?: string;
  /** Optional explicit auth hook overriding bearer token verification. */
  authenticator?: DaemonAuthenticator;
  clock?: ClockSource;
  kekMasterKey?: Uint8Array;
  kekPassphrase?: string;
  kekTtlMs?: number;
  kernelConfig?: Partial<Omit<KernelConfig, "dir" | "clock">>;
  spendBudget?: Partial<SpendBudgetConfig>;
  /** Optional injectable pi-ai Models instance (e.g., fauxProvider for deterministic tests/evals). */
  models?: Models;
  /** Optional pre-configured ModelPort overriding default ModelPort creation. */
  modelPort?: ModelPort;
  /** Optional default provider/model pair used by /api/runtime/turn when caller omits them. */
  defaultModel?: DaemonDefaultModelConfig;
  maxBodyBytes?: number;
  onStartupPhase?: (phase: StartupPhase) => void;
}

export interface DaemonStartupReport {
  phases: StartupPhase[];
  chainValid: boolean;
  chainCount: number;
  unlockedKekIds: string[];
  reconciledEffects: Array<{ effectId: string; state: EffectState; outcomeDetail: string }>;
}

export interface UnifiedCompartmentShredOutcome {
  shreddedRecordIds: string[];
  pendingHoldRecordIds: string[];
  kekDestroyed: boolean;
  purgedMemoryEntries: number;
  purgedFtsRows: number;
  purgedSuppressions: number;
  invalidatedConversationIds: string[];
  purgedSynthesisRows: number;
  purgedTensionCards: number;
  purgedDaemonMandates: number;
  purgedDaemonDeliberations: number;
  purgedDaemonCommitments: number;
  purgedDaemonChatTurns: number;
  purgedDaemonEvents: number;
  purgedPendingEvidence: number;
  purgedPreimageFiles: number;
  revokedSpaceSecrets: number;
}

export interface DaemonHandle {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly wsUrl: string;
  readonly authToken: string | null;
  readonly startupReport: DaemonStartupReport;
  readonly kernel: Microkernel;
  readonly kekManager: KekManager;
  readonly vault: CredentialVault;
  readonly redactor: OutputRedactor;
  readonly scanner: PreSendSecretScanner;
  readonly store: DaemonStore;
  readonly memoryStore: MemoryProjectionStore;
  readonly synthesisStore: LivingSynthesisStore;
  readonly tensionStore: TensionCardStore;
  readonly cognitiveRuntime: CognitiveRuntime;
  readonly modelPort: ModelPort;
  /** Returns a SpendPersistenceStore adapter wiring ModelPort directly to daemon.sqlite across restarts. */
  createModelSpendStore(): SpendPersistenceStore;
  close(): Promise<void>;
}

export const SYSTEM_AUDIT_COMPARTMENT = "system:audit";
export const HUMAN_PORT_ID = "human-port";
export const DAEMON_PORT_ID = "daemon-port";
