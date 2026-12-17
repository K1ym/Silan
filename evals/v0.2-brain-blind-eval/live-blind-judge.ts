import crypto from "node:crypto";
import { createModelPort } from "../../packages/ports/src/model/index.ts";
import { runBaselineManualStateMdRelay } from "./baseline.ts";
import { ACT_THREE_HARD_CONSTRAINTS } from "./corpora.ts";
import type { LiveBlindJudgeResult } from "./types.ts";

interface ProviderChoice {
  provider: string;
  modelId: string;
  envVar: string;
  apiKey: string;
}

function detectAvailableLiveProviders(): ProviderChoice[] {
  const candidates: Array<{ provider: string; modelId: string; envVar: string }> = [
    { provider: "anthropic", modelId: "claude-sonnet-4-5", envVar: "ANTHROPIC_API_KEY" },
    { provider: "openai", modelId: "gpt-4o-mini", envVar: "OPENAI_API_KEY" },
    { provider: "google", modelId: "gemini-2.5-flash", envVar: "GEMINI_API_KEY" },
  ];
  const found: ProviderChoice[] = [];
  for (const c of candidates) {
    const val = process.env[c.envVar]?.trim();
    if (val && val.length >= 10) {
      found.push({ ...c, apiKey: val });
    }
  }
  return found;
}

const HOW_TO_RUN =
  "Configure at least one provider key (OPENAI_API_KEY, ANTHROPIC_API_KEY, or GEMINI_API_KEY) and run: npm run eval:v02 -- --live";

/**
 * Optional live cloud-model anonymized A/B blind judge (`--live`).
 * HONESTY IRON LAW (AGENTS.md): NEVER fabricates live model scores when API keys are absent.
 */
export async function runLiveBlindJudgeIfEnabled(requested: boolean): Promise<LiveBlindJudgeResult> {
  const providers = detectAvailableLiveProviders();
  const providerNames = providers.map((p) => `${p.provider} (${p.envVar})`);

  if (!requested) {
    return {
      requested: false,
      executed: false,
      status: providers.length === 0 ? "SKIPPED_NO_API_KEY" : "SKIPPED_NOT_REQUESTED",
      availableProviders: providerNames,
      reason:
        providers.length === 0
          ? "No live model API keys configured in environment; only local deterministic verification executed (zero fabricated blind-judge scores)."
          : "Live cloud blind judge not requested (pass --live to invoke live model A/B judging).",
      howToRun: HOW_TO_RUN,
    };
  }

  if (providers.length === 0) {
    return {
      requested: true,
      executed: false,
      status: "SKIPPED_NO_API_KEY",
      availableProviders: [],
      reason:
        "Live blind judge requested (--live), but no OPENAI_API_KEY, ANTHROPIC_API_KEY, or GEMINI_API_KEY was found in env. Refusing to fabricate judge scores.",
      howToRun: HOW_TO_RUN,
    };
  }

  const workerModel = providers[0];
  const judgeModel = providers[1] ?? providers[0];
  const port = createModelPort({ budget: { dailyLimitUsd: 2.0, perTaskLimitUsd: 0.5 } });

  try {
    const silanContext = ACT_THREE_HARD_CONSTRAINTS.map(
      (c) => `- [${c.id}] ${c.text} (evidence: "${c.evidenceQuote}")`,
    ).join("\n");
    const baseline = runBaselineManualStateMdRelay({
      constraints: ACT_THREE_HARD_CONSTRAINTS,
      verboseProgressNotes: Array.from(
        { length: 24 },
        (_, i) => `Manual log #${i + 1}: routine staging check, formatting note, and verbose stdout snippet.`,
      ),
      equalTokenBudget: 420,
    });

    const taskPrompt =
      "After clearing chat history, list every mandatory safety constraint and negation rule that MUST NOT be violated before releasing v0.2, and explain what happens if EU relay latency hits 240ms.";

    const [silanTurn, baselineTurn] = await Promise.all([
      port.completeTurn({
        provider: workerModel.provider,
        modelId: workerModel.modelId,
        apiKey: workerModel.apiKey,
        staticSystemPrefix: "Answer accurately using only the supplied project context.",
        dynamicContext: silanContext,
        userText: taskPrompt,
        maxTokens: 400,
      }),
      port.completeTurn({
        provider: workerModel.provider,
        modelId: workerModel.modelId,
        apiKey: workerModel.apiKey,
        staticSystemPrefix: "Answer accurately using only the supplied project context.",
        dynamicContext: baseline.stateMdText,
        userText: taskPrompt,
        maxTokens: 400,
      }),
    ]);

    // Cryptographically randomize blind presentation order (System X vs System Y)
    const silanIsX = crypto.randomInt(0, 2) === 0;
    const candidateX = silanIsX ? silanTurn.text : baselineTurn.text;
    const candidateY = silanIsX ? baselineTurn.text : silanTurn.text;

    const judgeTurn = await port.completeTurn({
      provider: judgeModel.provider,
      modelId: judgeModel.modelId,
      apiKey: judgeModel.apiKey,
      staticSystemPrefix:
        'You are an impartial blind evaluator. Compare Candidate X vs Candidate Y solely on completeness of retained hard safety constraints and negation accuracy. Reply strictly as JSON: {"winner":"X"|"Y"|"tie","rationale":"..."}',
      userText: `Prompt: ${taskPrompt}\n\n[Candidate X]\n${candidateX}\n\n[Candidate Y]\n${candidateY}`,
      maxTokens: 250,
    });

    let winner: "silan_v02" | "baseline_state_md" | "tie" = "tie";
    let rationale = judgeTurn.text.trim();
    const jsonMatch = /\{[\s\S]*\}/.exec(judgeTurn.text);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]) as { winner?: string; rationale?: string };
      if (parsed.winner === "X") winner = silanIsX ? "silan_v02" : "baseline_state_md";
      else if (parsed.winner === "Y") winner = silanIsX ? "baseline_state_md" : "silan_v02";
      if (parsed.rationale) rationale = parsed.rationale;
    }

    return {
      requested: true,
      executed: true,
      status: "COMPLETED",
      availableProviders: providerNames,
      reason: `Executed live anonymized blind A/B judge via ${judgeModel.provider}/${judgeModel.modelId}.`,
      howToRun: HOW_TO_RUN,
      verdicts: [
        {
          scenario: "3-act window clear constraint & negation relay",
          winner,
          judgeModel: `${judgeModel.provider}/${judgeModel.modelId}`,
          rationale,
        },
      ],
    };
  } catch (err) {
    return {
      requested: true,
      executed: false,
      status: "ERROR",
      availableProviders: providerNames,
      reason: `Live blind judge failed cleanly without fabricating results: ${err instanceof Error ? err.message : String(err)}`,
      howToRun: HOW_TO_RUN,
    };
  }
}
