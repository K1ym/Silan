import { useAtomValue } from "@effect/atom-react";
import {
  AliceModelSettingsWrite,
  AliceReasoningEffort,
  type AliceModelProtocol,
  type EnvironmentId,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { useId, useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const decodeModel = Schema.decodeUnknownOption(AliceModelSettingsWrite);
const defaultBaseUrl = "https://api.openai.com/v1";

export function AliceModelSettings({
  environmentId,
  model,
}: {
  readonly environmentId: EnvironmentId;
  readonly model: ServerSettings["aliceModel"];
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const supportsModelSettings = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.aliceModelSettings === true,
  );
  if (!supportsModelSettings) return null;

  const { apiKey, ...config } = model ?? { apiKey: "" };
  const keyConfigured = apiKey !== "";
  return (
    <SettingsSection id={searchableSetting("alice-model").id} title={gt("Alice")}>
      <SettingsGroup>
        <AliceModelForm
          key={JSON.stringify([environmentId, config, keyConfigured])}
          environmentId={environmentId}
          model={model}
          keyConfigured={keyConfigured}
        />
      </SettingsGroup>
    </SettingsSection>
  );
}

function AliceModelForm({
  environmentId,
  model,
  keyConfigured,
}: {
  readonly environmentId: EnvironmentId;
  readonly model: ServerSettings["aliceModel"];
  readonly keyConfigured: boolean;
}) {
  const gt = useGT();
  const id = useId();
  const command = serverEnvironment.updateAliceModelSettings;
  const canEdit = useAtomValue(command.permissionAtom(environmentId));
  const update = useAtomCommand(command, { reportFailure: false });
  const [protocol, setProtocol] = useState<AliceModelProtocol>(
    model?.protocol ?? "chatCompletions",
  );
  const [baseUrl, setBaseUrl] = useState(model?.baseUrl ?? defaultBaseUrl);
  const [modelId, setModelId] = useState(model?.model ?? "");
  const [contextWindow, setContextWindow] = useState(model?.contextWindowTokens?.toString() ?? "");
  const [maxOutput, setMaxOutput] = useState(model?.maxOutputTokens?.toString() ?? "");
  const [effort, setEffort] = useState<AliceReasoningEffort | "default">(
    model?.reasoningEffort ?? "default",
  );
  const [keyDraft, setKeyDraft] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<"invalid" | "save" | null>(null);
  const protocols = {
    chatCompletions: gt("OpenAI-compatible Chat Completions"),
    responses: gt("OpenAI Responses"),
  };
  const efforts = {
    default: gt("Model default"),
    none: gt("None"),
    minimal: gt("Minimal"),
    low: gt("Low"),
    medium: gt("Medium"),
    high: gt("High"),
    xhigh: gt("Extra high"),
  };

  const save = async (next: AliceModelSettingsWrite | null) => {
    if (saving || !canEdit) return;
    setSaving(true);
    setError(null);
    const result = await update({ environmentId, input: { model: next } });
    setSaving(false);
    if (result._tag === "Success") {
      setKeyDraft("");
      setClearKey(false);
    } else {
      setError("save");
    }
  };
  const submit = () => {
    const next = decodeModel({
      protocol,
      baseUrl: baseUrl.trim(),
      model: modelId.trim(),
      ...(contextWindow === "" ? {} : { contextWindowTokens: Number(contextWindow) }),
      ...(maxOutput === "" ? {} : { maxOutputTokens: Number(maxOutput) }),
      ...(protocol === "responses" && effort !== "default" ? { reasoningEffort: effort } : {}),
      ...(clearKey ? { apiKey: null } : keyDraft.trim() ? { apiKey: keyDraft.trim() } : {}),
    });
    if (Option.isNone(next)) {
      setError("invalid");
      return;
    }
    void save(next.value);
  };

  return (
    <form
      className="p-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {model === null ? (
        <p className="mb-4 text-sm text-muted-foreground">
          <T>
            Alice uses the environment’s OpenAI-compatible text generation model until you save an
            Alice model.
          </T>
        </p>
      ) : null}
      <fieldset disabled={!canEdit || saving} className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor={id + "-protocol"}>
            <T>Protocol</T>
          </Label>
          <Select
            items={protocols}
            value={protocol}
            onValueChange={(value) => value && setProtocol(value)}
          >
            <SelectTrigger id={id + "-protocol"}>
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="chatCompletions">{protocols.chatCompletions}</SelectItem>
              <SelectItem value="responses">{protocols.responses}</SelectItem>
            </SelectPopup>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={id + "-model"}>
            <T>Model ID</T>
          </Label>
          <Input
            id={id + "-model"}
            value={modelId}
            required
            spellCheck={false}
            onChange={(event) => setModelId(event.target.value)}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={id + "-url"}>
            <T>Base URL</T>
          </Label>
          <Input
            id={id + "-url"}
            type="url"
            value={baseUrl}
            required
            spellCheck={false}
            onChange={(event) => setBaseUrl(event.target.value)}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={id + "-key"}>
            <T>API key</T>
          </Label>
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <Input
                id={id + "-key"}
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={keyDraft}
                placeholder={
                  clearKey
                    ? gt("Will be cleared on save")
                    : keyConfigured
                      ? gt("Key is set")
                      : gt("Not set")
                }
                onChange={(event) => {
                  setKeyDraft(event.target.value);
                  setClearKey(false);
                }}
              />
            </div>
            {keyConfigured ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setClearKey(!clearKey);
                  setKeyDraft("");
                }}
              >
                {clearKey ? <T>Keep key</T> : <T>Clear key</T>}
              </Button>
            ) : null}
          </div>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={id + "-context"}>
            <T>Context window (tokens)</T>
          </Label>
          <Input
            id={id + "-context"}
            type="number"
            min={4}
            placeholder="128000"
            value={contextWindow}
            onChange={(event) => setContextWindow(event.target.value)}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={id + "-output"}>
            <T>Max output (tokens)</T>
          </Label>
          <Input
            id={id + "-output"}
            type="number"
            min={1}
            placeholder="8192"
            value={maxOutput}
            onChange={(event) => setMaxOutput(event.target.value)}
          />
        </div>
        {protocol === "responses" ? (
          <div className="grid gap-1.5">
            <Label htmlFor={id + "-effort"}>
              <T>Reasoning effort</T>
            </Label>
            <Select
              items={efforts}
              value={effort}
              onValueChange={(value) => value && setEffort(value)}
            >
              <SelectTrigger id={id + "-effort"}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {(["default", ...AliceReasoningEffort.literals] as const).map((value) => (
                  <SelectItem key={value} value={value}>
                    {efforts[value]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
          <Button type="submit" disabled={!canEdit || saving}>
            {saving ? <T>Saving…</T> : <T>Save</T>}
          </Button>
          {model !== null ? (
            <Button
              type="button"
              variant="outline"
              disabled={!canEdit || saving}
              onClick={() => void save(null)}
            >
              <T>Use text generation model</T>
            </Button>
          ) : null}
        </div>
        {error ? (
          <p role="alert" className="text-sm text-destructive sm:col-span-2">
            {error === "invalid" ? (
              <T>Enter an HTTP or HTTPS base URL, a model ID, and valid token limits.</T>
            ) : (
              <T>Could not save the Alice model settings.</T>
            )}
          </p>
        ) : null}
      </fieldset>
    </form>
  );
}
