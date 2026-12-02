import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  SilanMemoryConsolidationSettings as ConsolidationSettings,
} from "@t3tools/contracts";
import { useGT } from "gt-react";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { serverEnvironment } from "../../state/server";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function SilanMemoryConsolidationSettings({
  environmentId,
  settings,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly settings: ConsolidationSettings;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const supportsMemory = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.silanConversations === true,
  );
  if (!supportsMemory) return null;

  const formattedTokens = settings.dailyMaxTokens.toLocaleString();
  const formattedCost = settings.dailyMaxCostUsd.toFixed(2);
  const settingMeta = searchableSetting("silan-memory-consolidation");

  return (
    <SettingsSection
      id="silan-memory-consolidation-section"
      title={gt("Memory consolidation", { $context: "silan memory consolidation settings" })}
    >
      <SettingsRow
        id={settingMeta.id}
        title={settingMeta.title}
        description={gt(
          "Allow Silan's model to propose merges, rewrites, retire proposals, and conflict checks without tools. When off, Tidy up runs zero-cost local checks only.",
          { $context: "silan memory consolidation settings" },
        )}
        control={
          <Switch
            checked={settings.llmEnabled}
            disabled={readOnly}
            aria-label={settingMeta.title}
            onCheckedChange={(checked) =>
              updateSettings({
                silanMemoryConsolidation: { llmEnabled: Boolean(checked) },
              })
            }
          />
        }
      >
        <p className="mt-1 text-xs text-muted-foreground tabular-nums">
          {gt("Daily caps · {calls} calls · {tokens} tokens · ${cost} USD", {
            calls: settings.dailyMaxCalls,
            tokens: formattedTokens,
            cost: formattedCost,
            $context: "silan memory consolidation daily caps",
          })}
        </p>
      </SettingsRow>
    </SettingsSection>
  );
}
