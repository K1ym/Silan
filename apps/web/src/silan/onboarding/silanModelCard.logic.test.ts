import { SILAN_FIRST_OUTPUT_TIMEOUT_DEFAULT_SECONDS } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { MessageResolver } from "../../i18n/messages";
import {
  applySilanModelPreset,
  createInitialSilanModelDraft,
  detectSilanModelPreset,
  formatSilanModelSummary,
  resolveSilanModelDraft,
  sanitizeModelTestError,
  silanRunBudgetMinutes,
} from "./silanModelCard.logic";

const identityMessageResolver: MessageResolver = ((message: unknown) =>
  typeof message === "string" ? message : "Custom") as MessageResolver;

describe("Silan model preset detection and selection", () => {
  it("matches known endpoints ignoring case and trailing slashes", () => {
    expect(detectSilanModelPreset("https://api.openai.com/v1/")).toBe("openai");
    expect(detectSilanModelPreset("HTTPS://API.ANTHROPIC.COM/v1")).toBe("anthropic");
    expect(detectSilanModelPreset("https://openrouter.ai/api/v1")).toBe("openrouter");
    expect(detectSilanModelPreset("http://localhost:11434/v1")).toBe("ollama");
    expect(detectSilanModelPreset("https://gateway.internal.example/v1")).toBe("custom");
  });

  it("switches suggested models across presets without clobbering custom model IDs", () => {
    const initial = createInitialSilanModelDraft(null);
    const anthropic = applySilanModelPreset({ ...initial, protocol: "responses" }, "anthropic");
    expect(anthropic).toMatchObject({
      preset: "anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      model: "claude-sonnet-4-6",
      protocol: "chatCompletions",
    });

    const openrouter = applySilanModelPreset(anthropic, "openrouter");
    expect(openrouter.model).toBe("openai/gpt-5.4");

    const customized = applySilanModelPreset(
      { ...openrouter, model: "deepseek/deepseek-r1" },
      "openai",
    );
    expect(customized.model).toBe("deepseek/deepseek-r1");
    expect(customized.baseUrl).toBe("https://api.openai.com/v1");
  });
});

describe("resolveSilanModelDraft", () => {
  it("treats blank or preset-only cloud drafts as an empty exit door in onboarding", () => {
    const untouched = createInitialSilanModelDraft(null);
    expect(resolveSilanModelDraft(untouched, { savedModel: null, allowEmptyExit: true })).toEqual({
      kind: "empty",
    });

    const clickedAnthropic = applySilanModelPreset(untouched, "anthropic");
    expect(
      resolveSilanModelDraft(clickedAnthropic, { savedModel: null, allowEmptyExit: true }),
    ).toEqual({ kind: "empty" });
  });

  it("validates URL, model, cloud API keys, token limits, and timeout bounds", () => {
    const base = createInitialSilanModelDraft(null);
    expect(
      resolveSilanModelDraft(
        { ...base, baseUrl: "ftp://invalid", model: "gpt-5.4", keyDraft: "sk-test" },
        { savedModel: null, allowEmptyExit: true },
      ),
    ).toEqual({ kind: "invalid", error: "invalidBaseUrl" });

    expect(
      resolveSilanModelDraft(
        { ...base, model: "", keyDraft: "sk-test" },
        { savedModel: null, allowEmptyExit: true },
      ),
    ).toEqual({ kind: "invalid", error: "missingModel" });

    expect(
      resolveSilanModelDraft(
        { ...base, model: "gpt-4.1", keyDraft: "" },
        { savedModel: null, allowEmptyExit: true },
      ),
    ).toEqual({ kind: "invalid", error: "missingApiKey" });

    expect(
      resolveSilanModelDraft(
        { ...base, model: "gpt-5.4", keyDraft: "sk-test", contextWindow: "2" },
        { savedModel: null, allowEmptyExit: false },
      ),
    ).toEqual({ kind: "invalid", error: "invalidTokenLimits" });

    expect(
      resolveSilanModelDraft(
        {
          ...base,
          model: "gpt-5.4",
          keyDraft: "sk-test",
          firstOutputTimeoutSeconds: 5,
        },
        { savedModel: null, allowEmptyExit: false },
      ),
    ).toEqual({ kind: "invalid", error: "invalidTimeout" });
  });

  it("accepts keyless Ollama and encodes non-default timeout, effort across protocols, and key clearing", () => {
    const ollama = applySilanModelPreset(createInitialSilanModelDraft(null), "ollama");
    expect(resolveSilanModelDraft(ollama, { savedModel: null, allowEmptyExit: true })).toEqual({
      kind: "valid",
      value: {
        protocol: "chatCompletions",
        baseUrl: "http://localhost:11434/v1",
        model: "qwen3:8b",
      },
    });
    expect(
      resolveSilanModelDraft(
        { ...ollama, effort: "medium" },
        { savedModel: null, allowEmptyExit: false },
      ),
    ).toEqual({
      kind: "valid",
      value: {
        protocol: "chatCompletions",
        baseUrl: "http://localhost:11434/v1",
        model: "qwen3:8b",
        reasoningEffort: "medium",
      },
    });

    const saved = {
      protocol: "responses" as const,
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-5.4",
      apiKey: "__T3_REDACTED_SECRET__",
      firstOutputTimeoutSeconds: SILAN_FIRST_OUTPUT_TIMEOUT_DEFAULT_SECONDS,
    };
    const configured = createInitialSilanModelDraft(saved);
    expect(
      resolveSilanModelDraft(
        {
          ...configured,
          effort: "high",
          firstOutputTimeoutSeconds: 300,
          clearKey: true,
          baseUrl: "https://gateway.internal.example/v1",
          preset: "custom",
        },
        { savedModel: saved, allowEmptyExit: false },
      ),
    ).toEqual({
      kind: "valid",
      value: {
        protocol: "responses",
        baseUrl: "https://gateway.internal.example/v1",
        model: "gpt-5.4",
        reasoningEffort: "high",
        firstOutputTimeoutSeconds: 300,
        apiKey: null,
      },
    });
  });
});

describe("Silan model display helpers", () => {
  it("formats spine summaries, redacts echoed API keys, and computes run budget minutes", () => {
    expect(
      formatSilanModelSummary(
        { preset: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-5.4" },
        identityMessageResolver,
      ),
    ).toEqual({
      driverKind: "openai",
      providerLabel: "OpenAI",
      model: "gpt-5.4",
    });

    expect(
      formatSilanModelSummary(
        {
          preset: "custom",
          baseUrl: "https://llm.corp.internal:8443/v1",
          model: "qwen3-coder",
        },
        identityMessageResolver,
      ),
    ).toEqual({
      driverKind: null,
      providerLabel: "llm.corp.internal:8443",
      model: "qwen3-coder",
    });

    expect(
      sanitizeModelTestError("401 Invalid key sk-secret-123456 provided", "sk-secret-123456"),
    ).toBe("401 Invalid key •••• provided");

    expect(silanRunBudgetMinutes(180)).toBeGreaterThanOrEqual(3);
  });
});
