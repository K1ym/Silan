import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { SilanConfigureMcpInput, type SilanMcpCategory } from "@t3tools/contracts/silan/mcp";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { useId, useState } from "react";

import { silan } from "../../state/silan";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsSection } from "./settingsLayout";

const decodeInput = Schema.decodeUnknownOption(SilanConfigureMcpInput);

export function SilanMcpSettings({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.silanMcpSettings === true,
  );
  const canEdit = useAtomValue(silan.configureMcp.permissionAtom(environmentId));
  return supported && canEdit ? (
    <SilanMcpForm key={environmentId} environmentId={environmentId} />
  ) : null;
}

function SilanMcpForm({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const id = useId();
  const catalogAtom = silan.mcpSettingsAtom(environmentId);
  const catalog = useAtomValue(catalogAtom);
  const refresh = useAtomRefresh(catalogAtom);
  const configure = useAtomCommand(silan.configureMcp, { reportFailure: false });
  const [transport, setTransport] = useState<"http" | "stdio">("http");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const categories: Record<SilanMcpCategory, string> = { read: gt("Read"), write: gt("Write") };
  const transports = { http: gt("HTTP"), stdio: gt("Stdio") };

  const change = async (input: SilanConfigureMcpInput) => {
    if (pending) return false;
    setPending(true);
    setError(false);
    const result = await configure({ environmentId, input });
    setPending(false);
    setError(result._tag === "Failure");
    return result._tag === "Success";
  };

  return (
    <SettingsSection title={gt("Silan MCP servers")}>
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          const text = (key: string) => String(data.get(key) ?? "").trim();
          const secret = String(data.get("secret") ?? "");
          const args = String(data.get("args") ?? "");
          const input = decodeInput({
            action: "add",
            name: text("displayName"),
            transport:
              transport === "http"
                ? { kind: "http", url: text("url") }
                : {
                    kind: "stdio",
                    command: text("command"),
                    args: args ? args.split(/\r?\n/u) : [],
                    ...(text("secretEnv") ? { secretEnv: text("secretEnv") } : {}),
                  },
            ...(secret ? { secret } : {}),
          });
          if (input._tag === "None") {
            setError(true);
            return;
          }
          void change(input.value).then((saved) => {
            if (saved) form.reset();
          });
        }}
      >
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor={id + "-name"}>
              <T>Server name</T>
            </Label>
            <Input
              id={id + "-name"}
              name="displayName"
              required
              maxLength={80}
              disabled={pending}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={id + "-transport"}>
              <T>Transport</T>
            </Label>
            <Select
              value={transport}
              onValueChange={(next) => {
                if (next === "http" || next === "stdio") setTransport(next);
              }}
              disabled={pending}
            >
              <SelectTrigger id={id + "-transport"}>
                <SelectValue>{transports[transport]}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="http">{transports.http}</SelectItem>
                <SelectItem value="stdio">{transports.stdio}</SelectItem>
              </SelectPopup>
            </Select>
          </div>
          {transport === "http" ? (
            <div className="space-y-1 sm:col-span-2">
              <Label htmlFor={id + "-url"}>
                <T>Server URL</T>
              </Label>
              <Input
                id={id + "-url"}
                name="url"
                type="url"
                required
                maxLength={2048}
                disabled={pending}
              />
            </div>
          ) : (
            <>
              <div className="space-y-1">
                <Label htmlFor={id + "-command"}>
                  <T>Command</T>
                </Label>
                <Input
                  id={id + "-command"}
                  name="command"
                  required
                  maxLength={512}
                  disabled={pending}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={id + "-secret-env"}>
                  <T>Secret environment variable</T>
                </Label>
                <Input
                  id={id + "-secret-env"}
                  name="secretEnv"
                  maxLength={128}
                  disabled={pending}
                />
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor={id + "-args"}>
                  <T>Arguments, one per line</T>
                </Label>
                <Textarea id={id + "-args"} name="args" rows={2} disabled={pending} />
              </div>
            </>
          )}
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor={id + "-secret"}>
              {transport === "http" ? gt("Bearer token") : gt("Secret value")}
            </Label>
            <Input
              id={id + "-secret"}
              name="secret"
              type="password"
              autoComplete="new-password"
              maxLength={4096}
              disabled={pending}
            />
          </div>
        </div>
        <Button type="submit" size="sm" disabled={pending}>
          <T>Add server</T>
        </Button>
      </form>
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          <T>Could not update Silan MCP servers.</T>
        </p>
      ) : null}
      {AsyncResult.isFailure(catalog) ? (
        <Button variant="outline" size="sm" onClick={refresh}>
          <T>Try again</T>
        </Button>
      ) : null}
      {AsyncResult.isSuccess(catalog) ? (
        <ul className="space-y-3">
          {catalog.value.servers.map((server) => (
            <li className="space-y-2 rounded-md border p-3" key={server.id}>
              <div className="flex flex-wrap items-center gap-2">
                <strong className="text-sm">{server.name}</strong>
                <span className="text-xs text-muted-foreground">
                  {transports[server.transport]}
                  {" · "}
                  {server.status === "ready" ? gt("Ready") : gt("Unavailable")}
                </span>
                <div className="ms-auto flex gap-1">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={pending || catalog.waiting}
                    onClick={() => void change({ action: "refresh", serverId: server.id })}
                  >
                    <T>Refresh tools</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={pending || catalog.waiting}
                    onClick={() => void change({ action: "remove", serverId: server.id })}
                  >
                    <T>Remove</T>
                  </Button>
                </div>
              </div>
              <ul className="space-y-2">
                {server.tools.map((tool) => {
                  const setTool = (enabled: boolean, category: SilanMcpCategory) =>
                    void change({
                      action: "setTool",
                      serverId: server.id,
                      tool: tool.name,
                      enabled,
                      category,
                    });
                  const disabled = pending || catalog.waiting || server.status !== "ready";
                  return (
                    <li className="flex items-center justify-between gap-2" key={tool.name}>
                      <label className="flex min-w-0 items-center gap-2 text-sm">
                        <Checkbox
                          checked={tool.enabled}
                          disabled={disabled}
                          onCheckedChange={(checked) => setTool(checked === true, tool.category)}
                        />
                        <span className="wrap-anywhere">{tool.name}</span>
                      </label>
                      <Select
                        value={tool.category}
                        disabled={disabled || tool.requiresWrite}
                        onValueChange={(category) => {
                          if (category === "read" || category === "write")
                            setTool(tool.enabled, category);
                        }}
                      >
                        <SelectTrigger aria-label={gt("Tool access")}>
                          <SelectValue>{categories[tool.category]}</SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="read">{categories.read}</SelectItem>
                          <SelectItem value="write">{categories.write}</SelectItem>
                        </SelectPopup>
                      </Select>
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ul>
      ) : null}
    </SettingsSection>
  );
}
