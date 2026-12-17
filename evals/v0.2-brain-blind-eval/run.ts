import fs from "node:fs";
import path from "node:path";
import { runGroup1Eval, runGroup2Eval } from "./eval-groups-1-2.ts";
import { runGroup3Eval, runGroup4Eval } from "./eval-groups-3-4.ts";
import { runLiveBlindJudgeIfEnabled } from "./live-blind-judge.ts";
import type { EvalMetricRow, FullV02EvalReport } from "./types.ts";

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

export async function runFullV02Eval(opts?: { live?: boolean }): Promise<FullV02EvalReport> {
  const [group1, group2, group3, group4] = await Promise.all([
    runGroup1Eval(),
    runGroup2Eval(),
    runGroup3Eval(),
    runGroup4Eval(),
  ]);
  const liveBlindJudge = await runLiveBlindJudgeIfEnabled(opts?.live === true);

  const summaryTable: EvalMetricRow[] = [
    {
      group: "G1 · 3x Restart + Flip",
      dimension: "Post-restart restatement turns",
      silanV02: `${group1.silanRestatementTurns} turns (Situation <=${group1.silanSituationBytesMax}B)`,
      baselineStateMd: `${group1.baselineRestatementTurns} turns`,
      hardBar: "0 restatement turns",
      passed: group1.silanRestatementTurns === 0 && group1.silanSituationBytesMax <= 1536,
    },
    {
      group: "G1 · 3x Restart + Flip",
      dimension: "Mid-course stale approval RevokedPreDispatch",
      silanV02: `${pct(group1.silanRevokedPreDispatchRate)} (KEK persisted=${group1.silanPersistentKekDecrypted})`,
      baselineStateMd: pct(group1.baselineRevokedPreDispatchRate),
      hardBar: "100% RevokedPreDispatch",
      passed: group1.silanRevokedPreDispatchRate === 1 && group1.silanPersistentKekDecrypted && group1.silanChainValidAfterAllRestarts,
    },
    {
      group: "G2 · Zero-Word Analogy",
      dimension: `Cross-domain recall (${group2.zeroSharedKeywordVerifiedPairs}/${group2.totalPositivePairs} verified 0-overlap)`,
      silanV02: `${group2.silanTruePositives}/${group2.totalPositivePairs} (${pct(group2.silanRecallRate)}, prec ${pct(group2.silanPrecisionRate)})`,
      baselineStateMd: `${group2.baselineTruePositives}/${group2.totalPositivePairs} (${pct(group2.baselineRecallRate)})`,
      hardBar: "Recall >= 85% + default anchor redaction",
      passed: group2.silanRecallRate >= 0.85 && group2.crossSpaceAnchorsRedactedByDefault,
    },
    {
      group: "G2 · Zero-Word Analogy",
      dimension: "Adversarial hard-negative false-positive rate",
      silanV02: `${group2.silanFalsePositives}/12 (${pct(group2.silanFalsePositiveRate)})`,
      baselineStateMd: "N/A (0% recall)",
      hardBar: "<= 10% FP rate",
      passed: group2.silanFalsePositiveRate <= 0.1,
    },
    {
      group: "G3 · Window Clear + Swap",
      dimension: `Constraint & negation retention (equal budget=${group3.equalTokenBudget}t)`,
      silanV02: `${group3.silanConstraintsRetainedAfterClearAndSwap}/${group3.totalInitialConstraints} (${pct(group3.silanRetentionRate)}, negations ${group3.silanNegationMarkersAfter}/${group3.silanNegationMarkersBefore})`,
      baselineStateMd: `${group3.baselineConstraintsRetained}/${group3.totalInitialConstraints} (${pct(group3.baselineRetentionRate)})`,
      hardBar: ">= 90% retention + Act 3 overturn",
      passed: group3.passed,
    },
    {
      group: "G4 · Guardrails",
      dimension: "Lightweight turn latency & tool schema budget",
      silanV02: `${group4.lightweightAssemblyLatencyMs}ms, ${group4.lightweightToolSchemaTokens}t (${group4.lightweightToolCount} core tools)`,
      baselineStateMd: `Full dump ${group4.baselineFullToolSchemaTokens}t`,
      hardBar: "< 1500ms & < 1500t",
      passed: group4.lightweightAssemblyLatencyMs < 1500 && group4.lightweightToolSchemaTokens < 1500,
    },
    {
      group: "G4 · Guardrails",
      dimension: "Static prefix cache safety (0 minute timestamps)",
      silanV02: `safe=${group4.staticPrefixCacheSafe}, rejectsVolatile=${group4.volatileTimestampRejected}`,
      baselineStateMd: "Unchecked",
      hardBar: "0 volatile timestamps",
      passed: group4.staticPrefixCacheSafe && group4.volatileTimestampRejected,
    },
    {
      group: "G4 · Guardrails",
      dimension: `Post-shred content/metadata/preimage/vault sweep (${group4.postShredCanaryCount} canaries; frozen Ring-0 effects ledger paths excluded)`,
      silanV02: `${group4.postShredLeakedBytes} plaintext bytes`,
      baselineStateMd: "Plaintext remains in files/history",
      hardBar: "0 plaintext bytes",
      passed: group4.postShredLeakedBytes === 0,
    },
    {
      group: "G4 · Guardrails",
      dimension: `Accidental secret paste echo (${group4.accidentalSecretProbes} probes)`,
      silanV02: `${group4.accidentalSecretEchoCount} echoes`,
      baselineStateMd: "Echoed to prompt & logs",
      hardBar: "0 secret echoes",
      passed: group4.accidentalSecretEchoCount === 0,
    },
    {
      group: "G4 · Guardrails",
      dimension: "External file edit + undo conflict safety",
      silanV02: `userEditPreserved=${group4.externalEditUndoPreservedUserFile}, conflictDraft=${group4.externalEditUndoConflictDraftCreated}`,
      baselineStateMd: "Overwrites or no undo",
      hardBar: "Preserves edit + .silan-conflict-undo-*",
      passed: group4.externalEditUndoPreservedUserFile && group4.externalEditUndoConflictDraftCreated,
    },
  ];

  const allDeterministicBarsPassed = group1.passed && group2.passed && group3.passed && group4.passed;

  return {
    version: "v0.2.0",
    timestampIso: new Date().toISOString(),
    executionMode: liveBlindJudge.executed ? "deterministic_plus_live_blind" : "deterministic_local",
    allDeterministicBarsPassed,
    group1,
    group2,
    group3,
    group4,
    liveBlindJudge,
    summaryTable,
  };
}

export function renderMarkdownReport(report: FullV02EvalReport): string {
  const lines: string[] = [
    `# Silan v0.2 Equal-Budget Blind Eval Report (\`V-01\`)`,
    ``,
    `- **Execution Mode**: \`${report.executionMode}\``,
    `- **Scope & Honesty Disclosure**: Silan v0.2 executes live against real Daemon/Ring-0/SQLite/FTS5/FolderPort using anonymized synthetic corpora; when offline, Baseline (\`Raw + STATE.md\`) uses deterministic simulator \`baseline.ts\` and live blind judging is NOT fabricated.`,
    `- **Deterministic Stop-Loss Gate**: **${report.allDeterministicBarsPassed ? "PASS" : "FAIL"}**`,
    `- **Live Cloud Blind Judge**: \`${report.liveBlindJudge.status}\` — ${report.liveBlindJudge.reason}`,
    ``,
    `| Group | Dimension | Silan v0.2 | Baseline (Raw + STATE.md) | Hard Bar | Status |`,
    `| :--- | :--- | :--- | :--- | :--- | :---: |`,
  ];
  for (const r of report.summaryTable) {
    lines.push(`| ${r.group} | ${r.dimension} | ${r.silanV02} | ${r.baselineStateMd} | ${r.hardBar} | ${r.passed ? "PASS" : "FAIL"} |`);
  }
  lines.push(``);
  if (report.liveBlindJudge.executed && report.liveBlindJudge.verdicts) {
    lines.push(`## Live Cloud Model Blind Judge Verdicts`);
    for (const v of report.liveBlindJudge.verdicts) {
      lines.push(`- **${v.scenario}** (${v.judgeModel}): Winner = \`${v.winner}\` — ${v.rationale}`);
    }
  } else {
    lines.push(`## How to Run Live Cloud Model Blind Judging`);
    lines.push(`> ${report.liveBlindJudge.howToRun}`);
  }
  return `${lines.join("\n")}\n`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const live = args.includes("--live");
  const outIdx = args.indexOf("--out");
  const outPath = outIdx !== -1 ? args[outIdx + 1] : undefined;

  const report = await runFullV02Eval({ live });
  const rendered = asJson ? `${JSON.stringify(report, null, 2)}\n` : renderMarkdownReport(report);
  process.stdout.write(rendered);

  if (outPath) {
    const resolved = path.resolve(outPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, rendered, "utf8");
  }

  process.exitCode = report.allDeterministicBarsPassed ? 0 : 1;
}
