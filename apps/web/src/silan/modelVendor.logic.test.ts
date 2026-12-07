import { describe, expect, it } from "vite-plus/test";

import { resolveModelVendor, type ModelVendorId } from "./modelVendor.logic";

describe("resolveModelVendor", () => {
  it.each<readonly [string, ModelVendorId | null]>([
    // OpenAI
    ["gpt-5.4", "openai"],
    ["gpt-4o-mini", "openai"],
    ["o1", "openai"],
    ["o3-mini", "openai"],
    ["o4-mini-high", "openai"],
    ["chatgpt-4o-latest", "openai"],
    ["openai/gpt-5.4", "openai"],
    ["openrouter/openai/o3", "openai"],
    // Anthropic
    ["claude-sonnet-4-5", "anthropic"],
    ["claude-sonnet-4-6", "anthropic"],
    ["claude-opus-4-1", "anthropic"],
    ["claude-3-7-sonnet-20250219", "anthropic"],
    ["anthropic/claude-3.7-sonnet", "anthropic"],
    ["devin/claude-sonnet-4-6", "anthropic"],
    // Gemini / Google
    ["gemini-2.5-pro", "gemini"],
    ["gemini-4-hydrogen", "gemini"],
    ["google/gemini-2.5-flash", "gemini"],
    ["gemma-3-27b", "gemini"],
    // DeepSeek
    ["deepseek-r1", "deepseek"],
    ["deepseek-reasoner", "deepseek"],
    ["deepseek/deepseek-chat-v3", "deepseek"],
    // Qwen
    ["qwen3:8b", "qwen"],
    ["qwen2.5-coder-32b", "qwen"],
    ["qwq-32b", "qwen"],
    ["qwen/qwen3-235b", "qwen"],
    // Mistral
    ["mistral-large-latest", "mistral"],
    ["codestral-latest", "mistral"],
    ["pixtral-large", "mistral"],
    ["devstral-small", "mistral"],
    ["mistralai/mixtral-8x22b", "mistral"],
    // xAI / Grok
    ["grok-3", "xai"],
    ["grok-4-fast", "xai"],
    ["x-ai/grok-3-mini", "xai"],
    // Moonshot / Kimi
    ["kimi-k2", "moonshot"],
    ["moonshot-v1-128k", "moonshot"],
    ["moonshotai/kimi-k2-thinking", "moonshot"],
    // Zhipu / GLM
    ["glm-4.5", "zhipu"],
    ["chatglm3-6b", "zhipu"],
    ["z-ai/glm-4.6", "zhipu"],
    // Meta / Llama
    ["llama-4-maverick", "meta"],
    ["meta-llama/llama-3.3-70b-instruct", "meta"],
    // Vendor namespace fallback for custom fine-tunes
    ["openai/ft-my-custom", "openai"],
    ["anthropic/custom-eval", "anthropic"],
    ["google/experimental-model", "gemini"],
    // Case & whitespace tolerance
    ["  GPT-5.4  ", "openai"],
    ["Gemini-3-Pro", "gemini"],
    // Unknown / neutral fallback
    ["", null],
    ["   ", null],
    ["my-local-model", null],
    ["custom/private-endpoint-v1", null],
    ["openrouter/auto", null],
  ])("maps %j to %j", (modelId, expected) => {
    expect(resolveModelVendor(modelId)).toBe(expected);
  });
});
