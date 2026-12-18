import type { createDaemon, DaemonHandle } from "../../daemon/src/index.ts";
import type {
  DaemonEvent,
  DaemonEventBatch,
  Mandate,
  SecretMetadata,
  Space,
  SpendBudgetConfig,
  SpendRecord,
} from "../../../packages/contracts/src/index.ts";
import type { SecretScanResult } from "../../../packages/secrets/src/index.ts";

export interface CliDeps {
  stdout?: (chunk: string) => void;
  stderr?: (chunk: string) => void;
  env?: Readonly<Record<string, string | undefined>>;
  authToken?: string;
  baseUrl?: string;
  dataDir?: string;
  cwd?: string;
  daemon?: DaemonHandle;
  fetchImpl?: typeof fetch;
  stdin?: string | (() => Promise<string>);
  readSecret?: (prompt: string) => Promise<string>;
  createDaemonImpl?: typeof createDaemon;
  waitForShutdown?: (handle: DaemonHandle) => Promise<void>;
  signal?: AbortSignal;
}

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  data?: unknown;
}

export interface ParsedArgv {
  positionals: string[];
  flags: Map<string, string[]>;
  booleans: Set<string>;
}

export interface GlobalCliOptions {
  json: boolean;
  help: boolean;
  url: string;
  hasExplicitUrl: boolean;
  dataDir?: string;
  tokenFile?: string;
  allowInsecureHttp: boolean;
}

export interface DaemonHealthResponse {
  ok: boolean;
  status: string;
  version: string;
  chainValid: boolean;
  startupPhases: string[];
  reconciledCount: number;
}

export interface SpendSummaryResponse {
  utcDay: string;
  budget: SpendBudgetConfig;
  dailySpentUsd: number;
  remainingDailyUsd: number;
  totalSpentUsd: number;
  records: SpendRecord[];
}

export interface PendingEffectSummary {
  effectId: string;
  state: string;
  effectiveClass: string | null;
  sinkId: string | null;
  targetPath: string | null;
  authorizeEpoch: number | null;
}

export interface DaemonStatusSummary {
  health: DaemonHealthResponse;
  spaces: Space[];
  activeSpaceCount: number;
  pendingEffects: PendingEffectSummary[];
  spend: SpendSummaryResponse;
  latestCursor: number;
}

export interface MandateFlipResponse {
  mandate: Mandate;
  previousEpoch: number;
  authorityEpoch: number;
}

export interface CompartmentShredResponse {
  compartmentId: string;
  shreddedRecordIds: string[];
  pendingHoldRecordIds: string[];
  kekDestroyed: boolean;
  purgedMemoryEntries?: number;
  purgedFtsRows?: number;
  purgedSuppressions?: number;
  invalidatedConversationIds?: string[];
  purgedSynthesisRows?: number;
  purgedTensionCards?: number;
  purgedDaemonMandates?: number;
  purgedDaemonDeliberations?: number;
  purgedDaemonCommitments?: number;
  purgedDaemonChatTurns?: number;
  purgedDaemonEvents?: number;
  purgedPendingEvidence?: number;
}

export type {
  DaemonEvent,
  DaemonEventBatch,
  Mandate,
  SecretMetadata,
  SecretScanResult,
  Space,
  SpendBudgetConfig,
  SpendRecord,
};
