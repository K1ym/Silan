import { CpuIcon, ServerIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { resolveModelVendor, type ModelVendorId } from "../../silan/modelVendor.logic";
import type { SilanModelPresetId } from "../../silan/onboarding/silanModelCard.logic";
import {
  AnthropicIcon,
  ClaudeAI,
  DeepSeekIcon,
  GeminiColorIcon,
  MetaIcon,
  MistralIcon,
  MoonshotIcon,
  OllamaIcon,
  OpenAI,
  OpenRouterIcon,
  QwenIcon,
  XaiIcon,
  ZhipuIcon,
} from "../Icons";

export function ModelVendorIcon({
  modelId,
  vendor,
  className = "size-3.5",
}: {
  readonly modelId?: string | null | undefined;
  readonly vendor?: ModelVendorId | null | undefined;
  readonly className?: string | undefined;
}) {
  const resolved = vendor !== undefined ? vendor : modelId ? resolveModelVendor(modelId) : null;
  const shared = cn("shrink-0", className);

  switch (resolved) {
    case "openai":
      return <OpenAI aria-hidden="true" className={cn(shared, "text-foreground/85")} />;
    case "anthropic":
      return <ClaudeAI aria-hidden="true" className={shared} />;
    case "gemini":
      return <GeminiColorIcon aria-hidden="true" className={shared} />;
    case "deepseek":
      return <DeepSeekIcon aria-hidden="true" className={cn(shared, "text-foreground/85")} />;
    case "qwen":
      return <QwenIcon aria-hidden="true" className={cn(shared, "text-foreground/85")} />;
    case "mistral":
      return <MistralIcon aria-hidden="true" className={cn(shared, "text-foreground/85")} />;
    case "xai":
      return <XaiIcon aria-hidden="true" className={cn(shared, "text-foreground/85")} />;
    case "moonshot":
      return <MoonshotIcon aria-hidden="true" className={cn(shared, "text-foreground/85")} />;
    case "zhipu":
      return <ZhipuIcon aria-hidden="true" className={cn(shared, "text-foreground/85")} />;
    case "meta":
      return <MetaIcon aria-hidden="true" className={cn(shared, "text-foreground/85")} />;
    case null:
      return (
        <CpuIcon
          aria-hidden="true"
          className={cn(shared, "text-muted-foreground")}
          strokeWidth={1.65}
        />
      );
  }
}

export function SilanPresetIcon({
  presetId,
  className = "size-3.5",
}: {
  readonly presetId: SilanModelPresetId;
  readonly className?: string | undefined;
}) {
  const shared = cn("shrink-0", className);
  switch (presetId) {
    case "openai":
      return <OpenAI aria-hidden="true" className={shared} />;
    case "anthropic":
      return <AnthropicIcon aria-hidden="true" className={shared} />;
    case "gemini":
      return <GeminiColorIcon aria-hidden="true" className={shared} />;
    case "openrouter":
      return <OpenRouterIcon aria-hidden="true" className={shared} />;
    case "ollama":
      return <OllamaIcon aria-hidden="true" className={shared} />;
    case "custom":
      return <ServerIcon aria-hidden="true" className={shared} strokeWidth={1.65} />;
  }
}
