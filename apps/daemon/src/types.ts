import type { ClockSource, EffectState, KernelConfig, Microkernel } from "../../../packages/kernel/src/index.ts";
import type { SpendBudgetConfig } from "../../../packages/contracts/src/index.ts";
import type { SpendPersistenceStore } from "../../../packages/ports/src/model/index.ts";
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
  /** Returns a SpendPersistenceStore adapter wiring ModelPort directly to daemon.sqlite across restarts. */
  createModelSpendStore(): SpendPersistenceStore;
  close(): Promise<void>;
}

export const SYSTEM_AUDIT_COMPARTMENT = "system:audit";
export const HUMAN_PORT_ID = "human-port";
export const DAEMON_PORT_ID = "daemon-port";
