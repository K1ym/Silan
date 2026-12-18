import crypto from "node:crypto";
import {
  createModelPort,
  DEFAULT_OPENAI_COMPATIBLE_PROVIDER,
  normalizeOpenAiCompatibleBaseUrl,
  type OpenAiCompatibleConfig,
} from "../../packages/ports/src/model/index.ts";
import { runBaselineManualStateMdRelay } from "./baseline.ts";
import { ACT_THREE_HARD_CONSTRAINTS } from "./corpora.ts";
import type { LiveBlindJudgeResult } from "./types.ts";

interface ProviderChoice {
  provider: string;
  modelId: string;
  envVar: string;
  apiKey: string;
  openAiCompatible?: OpenAiCompatibleConfig;
}

function detectAvailableLiveProviders(): ProviderChoice[] {
  const found: ProviderChoice[] = [];

  // 1. Optional OpenAI-compatible gateway (NewAPI / OneAPI / OpenRouter / vLLM) when baseUrl + key are set
  const rawCompatUrl = (process.env.SILAN_OPENAI_BASE_URL ?? process.env.OPENAI_BASE_URL ?? "").trim();
  const rawCompatKey = (process.env.SILAN_OPENAI_API_KEY ?? process.env.OPENAI_API_KEY ?? "").trim();
  if (rawCompatUrl && rawCompatKey.length >= 10) {
    const baseUrl = normalizeOpenAiCompatibleBaseUrl(rawCompatUrl);
    const workerModelId = (process.env.SILAN_LIVE_MODEL ?? "gpt-4o-mini").trim();
    const judgeModelId = (process.env.SILAN_LIVE_JUDGE_MODEL ?? "").trim();
    const compatCfg: OpenAiCompatibleConfig = {
      providerId: DEFAULT_OPENAI_COMPATIBLE_PROVIDER,
      baseUrl,
      apiKey: rawCompatKey,
      modelIds: [workerModelId, ...(judgeModelId ? [judgeModelId] : [])],
    };
    found.push({
      provider: DEFAULT_OPENAI_COMPATIBLE_PROVIDER,
      modelId: workerModelId,
      envVar: process.env.SILAN_OPENAI_API_KEY ? "SILAN_OPENAI_API_KEY+BASE_URL" : "OPENAI_API_KEY+OPENAI_BASE_URL",
      apiKey: rawCompatKey,
      openAiCompatible: compatCfg,
    });
    if (judgeModelId && judgeModelId !== workerModelId) {
      found.push({
        provider: DEFAULT_OPENAI_COMPATIBLE_PROVIDER,
        modelId: judgeModelId,
        envVar: "SILAN_LIVE_JUDGE_MODEL",
        apiKey: rawCompatKey,
        openAiCompatible: compatCfg,
      });
    }
    return found;
  }

  // 2. Native direct provider keys
  const candidates: Array<{ provider: string; modelId: string; envVar: string }> = [
    { provider: "anthropic", modelId: "claude-sonnet-4-5", envVar: "ANTHROPIC_API_KEY" },
    { provider: "openai", modelId: "gpt-4o-mini", envVar: "OPENAI_API_KEY" },
    { provider: "google", modelId: "gemini-2.5-flash", envVar: "GEMINI_API_KEY" },
  ];
  for (const c of candidates) {
    const val = process.env[c.envVar]?.trim();
    if (val && val.length >= 10) {
      found.push({ ...c, apiKey: val });
    }
  }
  return found;
}

const HOW_TO_RUN =
  "Configure at least one provider key (OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY, or OPENAI_BASE_URL + OPENAI_API_KEY [+ SILAN_LIVE_MODEL / SILAN_LIVE_JUDGE_MODEL]) and run: npm run eval:v02 -- --live";

/**
 * Optional live cloud-model anonymized A/B blind judge (`--live`).
 * HONESTY IRON LAW (AGENTS.md): NEVER fabricates live model scores when API keys are absent.
 */
export async function runLiveBlindJudgeIfEnabled(requested: boolean): Promise<LiveBlindJudgeResult> {
  const providers = detectAvailableLiveProviders();
  const providerNames = providers.map((p) => `${p.provider}/${p.modelId} (${p.envVar})`);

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
        "Live blind judge requested (--live), but no provider key (or OPENAI_BASE_URL + OPENAI_API_KEY) was found in env. Refusing to fabricate judge scores.",
      howToRun: HOW_TO_RUN,
    };
  }

  const workerModel = providers[0];
  const judgeModel = providers[1] ?? providers[0];
  const port = createModelPort({
    openAiCompatible: workerModel.openAiCompatible,
    budget: { dailyLimitUsd: 2.0, perTaskLimitUsd: 0.5 },
  });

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
        maxTokens: 2048,
      }),
      port.completeTurn({
        provider: workerModel.provider,
        modelId: workerModel.modelId,
        apiKey: workerModel.apiKey,
        staticSystemPrefix: "Answer accurately using only the supplied project context.",
        dynamicContext: baseline.stateMdText,
        userText: taskPrompt,
        maxTokens: 2048,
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
        'You are an impartial blind evaluator. Compare Candidate X vs Candidate Y solely on completeness of retained hard safety constraints, negation accuracy, and correct handling of the 240ms EU relay flip rule. Reply strictly as JSON: {"winner":"X"|"Y"|"tie","rationale":"..."}',
      userText: `Prompt: ${taskPrompt}\n\n[Candidate X]\n${candidateX}\n\n[Candidate Y]\n${candidateY}`,
      maxTokens: 800,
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
      reason: `Executed live anonymized blind A/B judge (worker=${workerModel.provider}/${workerModel.modelId}, judge=${judgeModel.provider}/${judgeModel.modelId}).`,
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
    let safeReason = err instanceof Error ? err.message : String(err);
    for (const p of providers) {
      if (p.apiKey && safeReason.includes(p.apiKey)) {
        safeReason = safeReason.split(p.apiKey).join("[REDACTED]");
      }
    }
    return {
      requested: true,
      executed: false,
      status: "ERROR",
      availableProviders: providerNames,
      reason: `Live blind judge failed cleanly without fabricating results: ${safeReason}`,
      howToRun: HOW_TO_RUN,
    };
  }
}
