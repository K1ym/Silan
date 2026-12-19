import type { Models } from "@earendil-works/pi-ai";
import type {
  CognitiveRuntime,
  CommitmentStore,
  DeliberationSearchStore,
  FolderSnapshotProvider,
  LivingSynthesisStore,
  MarginNoteStore,
  PreferenceRecorder,
  TensionCardStore,
} from "../../../packages/cognition/src/index.ts";
import type { RuntimeModelSettings, SpendBudgetConfig } from "../../../packages/contracts/src/index.ts";
import type { ClockSource, EffectState, KernelConfig, Microkernel } from "../../../packages/kernel/src/index.ts";
import type { MemoryProjectionStore } from "../../../packages/memory/src/index.ts";
import type { NoteStore } from "../../../packages/notes/src/index.ts";
import type { AsrProvider, AudioMemoPort } from "../../../packages/ports/src/audio/index.ts";
import type { ClipperHttpTransport, DnsLookupFn, WebClipperPort } from "../../../packages/ports/src/clipper/index.ts";
import type { ImeAuthContext, ImeEventInbox, ImePairingService } from "../../../packages/ports/src/ime/index.ts";
import type { ModelPort, SpendPersistenceStore } from "../../../packages/ports/src/model/index.ts";
import type {
  CredentialVault,
  KekManager,
  OutputRedactor,
  PreSendSecretScanner,
} from "../../../packages/secrets/src/index.ts";
import type { CognitionPurgeCounters } from "./route-helpers.ts";
import type { BrowserSessionManager } from "./session-auth.ts";
import type { DaemonStore } from "./store.ts";

export type StartupPhase =
  | "open_kernel"
  | "unlock_kek"
  | "validate_chain"
  | "reconcile_file_effects"
  | "bind_transport";

export type DaemonAuthMethod = "header" | "cookie" | "ws_ticket";

export interface DaemonAuthContext {
  ok: boolean;
  principal?: string;
  isHuman?: boolean;
  /** Optional server-bound space scope restricting non-human or scoped principals to one space. */
  spaceId?: string | null;
  /** How the request was authenticated (used for Cookie CSRF enforcement). */
  authMethod?: DaemonAuthMethod;
}

export interface DaemonAuthRequest {
  authorization?: string;
  tokenHeader?: string;
  cookieHeader?: string;
  remoteAddress?: string;
  origin?: string;
  url: URL;
  method?: string;
}

export type DaemonAuthenticator = (req: DaemonAuthRequest) => Promise<DaemonAuthContext> | DaemonAuthContext;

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
  /** Optional default provider/model pair used by /api/runtime/turn and /api/ime/assist when caller omits them. */
  defaultModel?: DaemonDefaultModelConfig;
  /** Optional pluggable ASR provider for /api/spaces/:spaceId/audio/memo & /api/ime/voice/transcribe. */
  asrProvider?: AsrProvider | null;
  /** Optional DNS lookup & HTTP transport overrides for SSRF-safe WebClipperPort (used in deterministic tests). */
  clipperDnsLookup?: DnsLookupFn;
  clipperTransport?: ClipperHttpTransport;
  /** Optional IME DPoP TTL overrides for deterministic testing. */
  imeAccessTokenTtlMs?: number;
  imeRollingRenewalTtlMs?: number;
  maxBodyBytes?: number;
  /** Reverse-proxy trust policy (`true` = loopback proxies, or explicit proxy IP list). Default: false. */
  trustedProxies?: boolean | readonly string[];
  /** Canonical public origin (e.g. `https://silan.example.com`) for reverse-proxied deployments. */
  publicOrigin?: string;
  /** Additional allowed browser origins (exact scheme+host+port) for HTTP/WS origin checks. */
  allowedOrigins?: readonly string[];
  /** Optional built SPA static directory served on single origin after `/health`, `/oauth/*`, and `/api/*`. */
  webDistDir?: string;
  onStartupPhase?: (phase: StartupPhase) => void;
}

export type DaemonOptions = DaemonConfig;

export interface DaemonStartupReport {
  phases: StartupPhase[];
  chainValid: boolean;
  chainCount: number;
  unlockedKekIds: string[];
  reconciledEffects: Array<{ effectId: string; state: EffectState; outcomeDetail: string }>;
  deferredPendingShreds?: Array<{ compartmentId: string; error: string }>;
  skippedGateways?: Array<{ id: string; providerId: string; code: string; reason: string }>;
}

export interface PendingShredCompartment {
  compartmentId: string;
  spaceId: string | null;
  pendingRecordIds: string[];
  requestedAtMs: number;
  updatedAtMs: number;
}

export interface PendingChildIsolatedShred {
  runId: string;
  isolatedCompartmentId: string;
  pendingHoldRecordIds: string[];
}

export interface UnifiedCompartmentShredOutcome {
  status?: "Shredded" | "ShredPending";
  shreddedChildRunIds?: string[];
  pendingChildren?: PendingChildIsolatedShred[];
  shreddedRecordIds: string[];
  pendingHoldRecordIds: string[];
  pendingShredRecorded: boolean;
  kekDestroyed: boolean;
  purgedMemoryEntries: number;
  purgedFtsRows: number;
  purgedSuppressions: number;
  invalidatedConversationIds: string[];
  purgedSynthesisRows: number;
  purgedTensionCards: number;
  purgedNotes: number;
  purgedNoteBlocks: number;
  purgedLedgerCommitments: number;
  purgedMarginNotes: number;
  purgedDeliberationDocs: number;
  purgedPreferenceSampleSets: number;
  purgedImeEvents: number;
  purgedImeCommitments: number;
  purgedClippedSources: number;
  purgedDaemonMandates: number;
  purgedDaemonDeliberations: number;
  purgedDaemonCommitments: number;
  purgedDaemonChatTurns: number;
  purgedDaemonEvents: number;
  purgedPendingEvidence: number;
  purgedPreimageFiles: number;
  tamperedPreimageAlerts: Array<{ fileName: string; observedMode: number; action: string }>;
  revokedSpaceSecrets: number;
  purgedSpaceSecretRows: number;
  tamperedSecretFiles: string[];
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
  readonly noteStore: NoteStore;
  readonly commitmentStore: CommitmentStore;
  readonly marginNoteStore: MarginNoteStore;
  readonly deliberationSearchStore: DeliberationSearchStore;
  readonly preferenceRecorder: PreferenceRecorder<DaemonAuthRequest>;
  readonly synthesisStore: LivingSynthesisStore;
  readonly tensionStore: TensionCardStore;
  readonly cognitiveRuntime: CognitiveRuntime;
  readonly imePairing: ImePairingService;
  readonly imeInbox: ImeEventInbox;
  readonly clipperPort: WebClipperPort;
  readonly audioPort: AudioMemoPort;
  readonly modelPort: ModelPort;
  /** Returns a SpendPersistenceStore adapter wiring ModelPort directly to daemon.sqlite across restarts. */
  createModelSpendStore(): SpendPersistenceStore;
  close(): Promise<void>;
}

export interface DaemonVariables {
  auth: DaemonAuthContext;
  imeAuth?: ImeAuthContext;
}

export interface DaemonRouterDeps {
  dataDir: string;
  daemonHost: string;
  getDaemonPort: () => number;
  kernel: Microkernel;
  kekManager: KekManager;
  vault: CredentialVault;
  getRedactorForAuth: (auth: DaemonAuthContext) => OutputRedactor;
  redactor: OutputRedactor;
  scanner: PreSendSecretScanner;
  store: DaemonStore;
  memoryStore: MemoryProjectionStore;
  noteStore: NoteStore;
  commitmentStore: CommitmentStore;
  marginNoteStore: MarginNoteStore;
  deliberationSearchStore: DeliberationSearchStore;
  preferenceRecorder: PreferenceRecorder<DaemonAuthRequest>;
  synthesisStore: LivingSynthesisStore;
  tensionStore: TensionCardStore;
  cognitiveRuntime: CognitiveRuntime;
  imePairing: ImePairingService;
  imeInbox: ImeEventInbox;
  clipperPort: WebClipperPort;
  audioPort: AudioMemoPort;
  folderSnapshotProvider: FolderSnapshotProvider;
  modelPort: ModelPort;
  hasInjectedModels: boolean;
  initialDefaultModel?: DaemonDefaultModelConfig;
  defaultModel?: DaemonDefaultModelConfig;
  getRuntimeModelSettings: () => RuntimeModelSettings;
  purgeCountersRef: CognitionPurgeCounters;
  activeIsolatedRunAborts: Map<string, AbortController>;
  authenticator: DaemonAuthenticator;
  baseAuthenticator: DaemonAuthenticator;
  sessionManager: BrowserSessionManager;
  allowedOrigins?: readonly string[];
  webDistDir?: string;
  startupReport: DaemonStartupReport;
  syncRedactor: () => void;
  nowMs: () => number;
}

export const SYSTEM_AUDIT_COMPARTMENT = "system:audit";
export const HUMAN_PORT_ID = "human-port";
export const DAEMON_PORT_ID = "daemon-port";

export function isIsolatedCompartmentId(compartmentId: string): boolean {
  const lower = compartmentId.toLowerCase();
  return lower.startsWith("cmp_isolated_") || lower.startsWith("cmp_review_");
}

export function isReservedCompartmentId(compartmentId: string): boolean {
  const lower = compartmentId.toLowerCase();
  return lower.startsWith("system:") || lower.startsWith("sys:") || isIsolatedCompartmentId(compartmentId);
}
