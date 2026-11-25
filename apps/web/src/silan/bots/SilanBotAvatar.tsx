import "./silanBots.css";

import { SILAN_FLOWER_PATH } from "@t3tools/client-runtime/state/silan";
import type { ProviderInstanceId } from "@t3tools/contracts";
import type {
  SilanBotGroupMember,
  SilanBotId,
  SilanBotRosterEntry,
  SilanBotRunner,
  SilanProjectLead,
} from "@t3tools/contracts/silan/bots";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";
import { memo } from "react";

import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { getDisplayModelName } from "../../components/chat/providerIconUtils";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { cn } from "../../lib/utils";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";
import { resolveBotAvatarRenderSpec } from "./botAssets";
import { deriveBotAvatarRingState, type BotAvatarRingState } from "./botState.logic";

export const SilanBotAvatar = memo(function SilanBotAvatar(props: {
  readonly seed: string | null | undefined;
  readonly state?: BotAvatarRingState;
  readonly size?: number;
  readonly alt?: string;
  readonly className?: string;
}) {
  const size = props.size ?? 32;
  const state = props.state ?? "idle";
  const spec = resolveBotAvatarRenderSpec(props.seed, size);

  return (
    <span
      data-silan-bot-avatar={state}
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full",
        props.className,
      )}
      style={{ width: `${size}px`, height: `${size}px` }}
      role={props.alt ? "img" : undefined}
      aria-label={props.alt}
      aria-hidden={props.alt ? undefined : true}
    >
      {spec.kind === "preset" ? (
        <img
          src={spec.url}
          alt=""
          draggable={false}
          className="size-full object-cover select-none"
        />
      ) : (
        <span className="pointer-events-none relative block size-full overflow-hidden">
          {spec.layerUrls.map((layerUrl) => (
            <img
              key={layerUrl}
              src={layerUrl}
              alt=""
              draggable={false}
              className="pointer-events-none absolute max-w-none select-none"
              style={{
                width: `${spec.crop.widthPercent}%`,
                height: `${spec.crop.heightPercent}%`,
                left: `${spec.crop.leftPercent}%`,
                top: `${spec.crop.topPercent}%`,
              }}
            />
          ))}
        </span>
      )}
    </span>
  );
});

export const SilanMonogramAvatar = memo(function SilanMonogramAvatar(props: {
  readonly size?: number;
  readonly label?: string;
  readonly className?: string;
}) {
  const size = props.size ?? 28;
  const fontSize = Math.max(11, Math.round(size * 0.48));
  return (
    <span
      data-silan-monogram=""
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center rounded-full select-none",
        props.className,
      )}
      style={{ width: `${size}px`, height: `${size}px`, fontSize: `${fontSize}px` }}
      role={props.label ? "img" : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : true}
    >
      S
    </span>
  );
});

export const SilanGroupAvatar = memo(function SilanGroupAvatar(props: {
  readonly lead: SilanProjectLead;
  readonly members: ReadonlyArray<SilanBotGroupMember>;
  readonly botsById: ReadonlyMap<
    SilanBotId,
    Pick<SilanBotRosterEntry, "avatar" | "lifecycle" | "holds" | "activity" | "name">
  >;
  readonly size?: number;
  readonly className?: string;
}) {
  const size = props.size ?? 32;
  const subSize = Math.round(size * 0.72);
  const leadBot = props.lead.kind === "bot" ? props.botsById.get(props.lead.botId) : undefined;
  const backMember =
    props.members.find(
      (member) => props.lead.kind !== "bot" || member.botId !== props.lead.botId,
    ) ?? props.members[0];
  const backBot = backMember ? props.botsById.get(backMember.botId) : undefined;

  return (
    <span
      className={cn("relative inline-flex shrink-0 items-center justify-center", props.className)}
      style={{ width: `${size}px`, height: `${size}px` }}
      aria-hidden="true"
    >
      <span className="absolute top-0 right-0 opacity-85">
        {backBot ? (
          <SilanBotAvatar
            seed={backBot.avatar.seed}
            state={deriveBotAvatarRingState(backBot)}
            size={subSize}
          />
        ) : (
          <SilanMonogramAvatar size={subSize} />
        )}
      </span>
      <span className="absolute bottom-0 left-0 rounded-full ring-2 ring-background">
        {props.lead.kind === "silan" ? (
          <SilanMonogramAvatar size={subSize} />
        ) : leadBot ? (
          <SilanBotAvatar
            seed={leadBot.avatar.seed}
            state={deriveBotAvatarRingState(leadBot)}
            size={subSize}
          />
        ) : (
          <SilanMonogramAvatar size={subSize} />
        )}
      </span>
    </span>
  );
});

export function SilanCornerCalmFlower({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="-0.9808 -0.9954 1.9617 1.9108"
      aria-hidden="true"
      data-silan-corner-flower=""
      className={cn(
        "pointer-events-none absolute -top-10 -right-10 size-56 text-primary select-none",
        className,
      )}
    >
      <path d={SILAN_FLOWER_PATH} fill="none" stroke="currentColor" strokeWidth="0.022" />
    </svg>
  );
}

export interface RunnerOptionItem {
  readonly key: string;
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly providerLabel: string;
  readonly modelLabel: string;
  readonly entry: ProviderInstanceEntry | null;
}

function isSilanRunnerProviderReady(entry: ProviderInstanceEntry): boolean {
  if (entry.instanceId === "devReplay" || entry.driverKind === "devReplay") return false;
  if (!entry.installed) return false;
  if (entry.snapshot?.auth?.status === "unauthenticated") return false;
  if (entry.snapshot?.setup?.canAuthenticate && entry.snapshot?.auth?.status !== "authenticated") {
    return false;
  }
  return isProviderInstancePickerReady(entry);
}

export function buildRunnerOptions(
  entries: ReadonlyArray<ProviderInstanceEntry>,
): ReadonlyArray<RunnerOptionItem> {
  const options: Array<RunnerOptionItem> = [];
  const seenKeys = new Set<string>();

  for (const entry of entries) {
    if (!isSilanRunnerProviderReady(entry)) continue;
    for (const modelInfo of entry.models) {
      if (entry.driverKind === "antigravity" && modelInfo.slug === "default") continue;
      const key = `${entry.instanceId}::${modelInfo.slug}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      options.push({
        key,
        instanceId: entry.instanceId,
        model: modelInfo.slug,
        providerLabel: entry.displayName,
        modelLabel: getDisplayModelName(modelInfo),
        entry,
      });
    }
  }

  return options;
}

export function BotRunnerBadge({
  runner,
  entries,
  className,
}: {
  readonly runner: SilanBotRunner;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly className?: string;
}) {
  const matchedEntry = entries.find((item) => item.instanceId === runner.instanceId) ?? null;
  const providerLabel = matchedEntry?.displayName ?? String(runner.instanceId);
  const modelLabel =
    matchedEntry?.models.find((m) => m.slug === runner.model)?.name ??
    getDisplayModelName({ slug: runner.model, name: runner.model });

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border border-border/80 bg-secondary/50 px-2 py-0.5 text-xs text-foreground",
        className,
      )}
    >
      {matchedEntry ? (
        <ProviderInstanceIcon
          driverKind={matchedEntry.driverKind}
          displayName={matchedEntry.displayName}
          accentColor={matchedEntry.accentColor}
          acpRegistryIconUrl={matchedEntry.acpRegistryIconUrl}
          size="compact"
          showBadge={false}
          className="size-3.5"
          iconClassName="size-3.5"
        />
      ) : null}
      <span className="truncate font-normal">
        {providerLabel} · <span data-silan-mono="">{modelLabel}</span>
      </span>
    </span>
  );
}

export function BotRunnerSelect({
  value,
  entries,
  disabled,
  ariaLabel,
  onChange,
  wrapperClassName,
}: {
  readonly value: SilanBotRunner | null;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly disabled?: boolean;
  readonly ariaLabel?: string;
  readonly onChange: (next: SilanBotRunner) => void;
  readonly wrapperClassName?: string;
}) {
  const gt = useGT();
  const options = buildRunnerOptions(entries);
  const selectedKey = value ? `${value.instanceId}::${value.model}` : "";
  const activeOption = selectedKey ? options.find((opt) => opt.key === selectedKey) : undefined;

  const fallbackLabelEntry = value
    ? (entries.find((item) => item.instanceId === value.instanceId) ?? null)
    : null;
  const fallbackLabel =
    value && value.model.trim().length > 0
      ? `${fallbackLabelEntry?.displayName ?? String(value.instanceId)} · ${getDisplayModelName({
          slug: value.model,
          name: value.model,
        })}`
      : gt("Select provider & model");
  const unavailableReason =
    value && value.model.trim().length > 0 && !activeOption
      ? !fallbackLabelEntry
        ? gt("Unavailable")
        : !fallbackLabelEntry.enabled
          ? gt("Disabled")
          : !fallbackLabelEntry.installed
            ? gt("Not installed")
            : fallbackLabelEntry.snapshot?.auth?.status === "unauthenticated" ||
                (fallbackLabelEntry.snapshot?.setup?.canAuthenticate &&
                  fallbackLabelEntry.snapshot?.auth?.status !== "authenticated")
              ? gt("Not signed in")
              : fallbackLabelEntry.snapshot?.message?.trim() || gt("Unavailable")
      : null;

  if (options.length === 0) {
    return (
      <div
        data-testid="bot-runner-empty"
        className={cn(
          "flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-dashed border-border px-2.5 py-1.5 text-xs text-muted-foreground",
          wrapperClassName,
        )}
      >
        <span>
          {unavailableReason
            ? `${fallbackLabel} · ${unavailableReason}`
            : gt("No signed-in providers ready.")}
        </span>
        <Link
          to="/settings/providers"
          className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline"
        >
          {gt("Sign in in Settings")}
          <ArrowUpRightIcon className="size-3" />
        </Link>
      </div>
    );
  }

  return (
    <div className={wrapperClassName}>
      <Select
        value={activeOption?.key ?? ""}
        disabled={disabled}
        onValueChange={(nextKey) => {
          if (!nextKey) return;
          const chosen = options.find((opt) => opt.key === nextKey);
          if (chosen) {
            onChange({ instanceId: chosen.instanceId, model: chosen.model });
          }
        }}
      >
        <SelectTrigger size="sm" aria-label={ariaLabel} className="w-full">
          <SelectValue>
            {activeOption ? (
              <span className="inline-flex items-center gap-1.5 truncate">
                {activeOption.entry ? (
                  <ProviderInstanceIcon
                    driverKind={activeOption.entry.driverKind}
                    displayName={activeOption.entry.displayName}
                    accentColor={activeOption.entry.accentColor}
                    acpRegistryIconUrl={activeOption.entry.acpRegistryIconUrl}
                    size="compact"
                    showBadge={false}
                    className="size-3.5"
                    iconClassName="size-3.5"
                  />
                ) : null}
                <span className="truncate">
                  {activeOption.providerLabel} ·{" "}
                  <span data-silan-mono="">{activeOption.modelLabel}</span>
                </span>
              </span>
            ) : (
              <span className="truncate text-muted-foreground">
                {fallbackLabel}
                {unavailableReason ? ` · ${unavailableReason}` : ""}
              </span>
            )}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {options.map((opt) => (
            <SelectItem key={opt.key} value={opt.key}>
              <span className="inline-flex items-center gap-2">
                {opt.entry ? (
                  <ProviderInstanceIcon
                    driverKind={opt.entry.driverKind}
                    displayName={opt.entry.displayName}
                    accentColor={opt.entry.accentColor}
                    acpRegistryIconUrl={opt.entry.acpRegistryIconUrl}
                    size="compact"
                    showBadge={false}
                    className="size-3.5"
                    iconClassName="size-3.5"
                  />
                ) : null}
                <span>
                  {opt.providerLabel} · <span data-silan-mono="">{opt.modelLabel}</span>
                </span>
              </span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}
