import type { DetectedSecretMatch } from "@t3tools/shared/secretDetector";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../../components/ui/select";
import "./silanChatCredentials.css";

export function SilanComposerSecretBar({
  matches,
  spaceTitle,
  canSaveToVault,
  saving,
  error,
  onSaveAndReplace,
  onStripAndSend,
  onSendAnyway,
  onDismiss,
}: {
  readonly matches: ReadonlyArray<DetectedSecretMatch>;
  readonly spaceTitle: string | null;
  readonly canSaveToVault: boolean;
  readonly saving: boolean;
  readonly error: string | null;
  readonly onSaveAndReplace: (options: {
    readonly name: string;
    readonly scope: "space" | "global";
  }) => void;
  readonly onStripAndSend: () => void;
  readonly onSendAnyway: () => void;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const primary = matches[0];
  const primaryKey = primary ? `${primary.kind}:${primary.previewHint}:${primary.start}` : "";

  const [prevKey, setPrevKey] = useState(primaryKey);
  const [name, setName] = useState(() => primary?.label ?? "");
  const [scope, setScope] = useState<"space" | "global">(() =>
    spaceTitle !== null ? "space" : "global",
  );

  if (prevKey !== primaryKey) {
    setPrevKey(primaryKey);
    setName(primary?.label ?? "");
    setScope(spaceTitle !== null ? "space" : "global");
  }

  if (!primary) return null;

  const scopeOptions: ReadonlyArray<{
    readonly value: "space" | "global";
    readonly label: string;
  }> = [
    ...(spaceTitle !== null
      ? [{ value: "space" as const, label: gt("Space · {space}", { space: spaceTitle }) }]
      : []),
    { value: "global", label: gt("Global") },
  ];

  return (
    <div
      role="alert"
      data-silan-composer-secret-bar=""
      className="mb-2 flex flex-col gap-2.5 px-3.75 py-3.25"
    >
      <div className="flex items-start justify-between gap-2.5">
        <div className="min-w-0 space-y-1 text-xs leading-5 text-foreground">
          <div>
            <span className="me-1.5 font-medium text-silan-ochre-foreground">
              <T>Send paused</T>
            </span>
            <span>
              {gt(
                "This message appears to contain a {kind} ({digest}). It has not been sent or shared with the model.",
                {
                  kind: primary.label,
                  digest: primary.previewHint,
                },
              )}
            </span>
          </div>
          <p className="text-muted-foreground">
            <T>
              If you send anyway, this secret will be transmitted to the model provider and cannot
              be recalled.
            </T>
          </p>
        </div>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={gt("Dismiss warning")}
          disabled={saving}
          onClick={onDismiss}
        >
          <XIcon aria-hidden="true" className="size-3.5" />
        </Button>
      </div>

      {canSaveToVault ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>
            <T>Save as:</T>
          </span>
          <div className="w-44 max-w-full">
            <Input
              size="compact"
              aria-label={gt("Credential name")}
              value={name}
              maxLength={120}
              disabled={saving}
              onChange={(event) => setName(event.currentTarget.value)}
            />
          </div>
          {scopeOptions.length > 1 ? (
            <div className="min-w-32">
              <Select
                items={scopeOptions.map((item) => ({ value: item.value, label: item.label }))}
                value={scope}
                disabled={saving}
                onValueChange={(next) => {
                  if (next === "space" || next === "global") setScope(next);
                }}
              >
                <SelectTrigger size="sm" aria-label={gt("Credential scope")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {scopeOptions.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ) : null}
          {primary.suggestedEnvVar ? (
            <span data-silan-mono="" className="text-2xs text-muted-foreground">
              {primary.suggestedEnvVar}
            </span>
          ) : null}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          <T>This connection cannot save new credentials to the vault.</T>
        </p>
      )}

      {error ? <p className="text-xs text-destructive-foreground">{error}</p> : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="default"
          size="compact"
          disabled={!canSaveToVault || saving}
          onClick={() =>
            onSaveAndReplace({
              name: name.trim() || primary.label,
              scope: spaceTitle !== null ? scope : "global",
            })
          }
        >
          {saving ? <T>Saving…</T> : <T>Save to vault and replace with reference</T>}
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="compact"
          disabled={saving}
          onClick={onStripAndSend}
        >
          <T>Remove secret and send</T>
        </Button>
        <Button
          type="button"
          variant="ghost-muted"
          size="compact"
          disabled={saving}
          onClick={onSendAnyway}
        >
          <T>Send anyway</T>
        </Button>
      </div>
    </div>
  );
}
