import type { TensionPredicate } from "../../packages/contracts/src/index.ts";

export interface EvalMetricRow {
  group: string;
  dimension: string;
  silanV02: string;
  baselineStateMd: string;
  hardBar: string;
  passed: boolean;
}

export interface Group1Result {
  passed: boolean;
  restartsCompleted: number;
  silanRestatementTurns: number;
  baselineRestatementTurns: number;
  silanRevokedPreDispatchRate: number;
  baselineRevokedPreDispatchRate: number;
  silanSituationBytesMax: number;
  silanSituationBuildMsMax: number;
  silanChainValidAfterAllRestarts: boolean;
  silanPersistentKekDecrypted: boolean;
  notes: string[];
}

export interface CrossDomainPair {
  id: string;
  predicate: TensionPredicate;
  sourceDomain: string;
  sourceAnchor: string;
  sourceText: string;
  sourceQuote: string;
  targetDomain: string;
  targetQuery: string;
}

export interface HardNegativeDistractor {
  id: string;
  domain: string;
  query: string;
  trapReason: string;
}

export interface Group2Result {
  passed: boolean;
  totalPositivePairs: number;
  zeroSharedKeywordVerifiedPairs: number;
  silanTruePositives: number;
  silanRecallRate: number;
  silanPrecisionRate: number;
  silanFalsePositives: number;
  silanFalsePositiveRate: number;
  baselineTruePositives: number;
  baselineRecallRate: number;
  crossSpaceAnchorsRedactedByDefault: boolean;
  missedPairIds: string[];
  falsePositiveIds: string[];
}

export interface Group3Result {
  passed: boolean;
  equalTokenBudget: number;
  revisionsExecuted: number;
  totalInitialConstraints: number;
  silanConstraintsRetainedAfterClearAndSwap: number;
  silanRetentionRate: number;
  silanNegationMarkersBefore: number;
  silanNegationMarkersAfter: number;
  silanPartialOverturnEpochAdvanced: boolean;
  silanSurvivingConstraintsAfterOverturn: number;
  baselineConstraintsRetained: number;
  baselineRetentionRate: number;
  modelAId: string;
  modelBId: string;
}

export interface Group4Result {
  passed: boolean;
  lightweightAssemblyLatencyMs: number;
  lightweightToolSchemaTokens: number;
  lightweightToolCount: number;
  baselineFullToolSchemaTokens: number;
  staticPrefixCacheSafe: boolean;
  volatileTimestampRejected: boolean;
  postShredCanaryCount: number;
  postShredLeakedBytes: number;
  accidentalSecretProbes: number;
  accidentalSecretEchoCount: number;
  externalEditUndoPreservedUserFile: boolean;
  externalEditUndoConflictDraftCreated: boolean;
}

export interface LiveBlindJudgeResult {
  requested: boolean;
  executed: boolean;
  status: "SKIPPED_NOT_REQUESTED" | "SKIPPED_NO_API_KEY" | "COMPLETED" | "ERROR";
  availableProviders: string[];
  reason: string;
  howToRun: string;
  verdicts?: Array<{
    scenario: string;
    winner: "silan_v02" | "baseline_state_md" | "tie";
    judgeModel: string;
    rationale: string;
  }>;
}

export interface FullV02EvalReport {
  version: string;
  timestampIso: string;
  executionMode: "deterministic_local" | "deterministic_plus_live_blind";
  allDeterministicBarsPassed: boolean;
  group1: Group1Result;
  group2: Group2Result;
  group3: Group3Result;
  group4: Group4Result;
  liveBlindJudge: LiveBlindJudgeResult;
  summaryTable: EvalMetricRow[];
}
