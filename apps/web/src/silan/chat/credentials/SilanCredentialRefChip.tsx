import type {
  SilanCredentialId,
  SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { KeyRoundIcon } from "lucide-react";

import { InlineButton } from "../../../components/ui/button";
import {
  Popover,
  PopoverClose,
  PopoverPopup,
  PopoverTrigger,
} from "../../../components/ui/popover";
import { useNowSecond } from "../../../hooks/useNowSecond";
import {
  describeTemporaryCredentialCountdown,
  formatCredentialDigest,
} from "../../settings/silanCredentials.logic";
import {
  parseCredentialReferenceSegments,
  resolveCredentialForChip,
} from "./silanChatCredentials.logic";
import "./silanChatCredentials.css";

export function formatTemporaryCredentialCountdownText(
  gt: ReturnType<typeof useGT>,
  expiresAt: string | null | undefined,
  nowMs: number,
): string | null {
  const countdown = describeTemporaryCredentialCountdown(expiresAt, nowMs);
  if (!countdown) return null;
  if (countdown.status === "expiring") {
    return gt("Temporary · expiring soon");
  }
  if (countdown.underOneMinute) {
    return gt("Temporary · <1m left");
  }
  if (countdown.hours > 0 && countdown.minutes > 0) {
    return gt("Temporary · {hours}h {minutes}m left", {
      hours: countdown.hours,
      minutes: countdown.minutes,
    });
  }
  if (countdown.hours > 0) {
    return gt("Temporary · {hours}h left", { hours: countdown.hours });
  }
  return gt("Temporary · {minutes}m left", { minutes: countdown.minutes });
}

export function SilanCredentialRefChip({
  slug,
  credentialId,
  credential,
  credentials,
  fallbackName,
  fallbackDigest,
  fallbackEnvVar,
  spacesById,
}: {
  readonly slug?: string | null | undefined;
  readonly credentialId?: SilanCredentialId | null | undefined;
  readonly credential?: SilanCredentialSummary | null | undefined;
  readonly credentials?: ReadonlyArray<SilanCredentialSummary> | undefined;
  readonly fallbackName?: string | null | undefined;
  readonly fallbackDigest?: string | null | undefined;
  readonly fallbackEnvVar?: string | null | undefined;
  readonly spacesById?: ReadonlyMap<SilanSpaceId, { readonly title: string }> | undefined;
}) {
  const gt = useGT();
  const nowMs = useNowSecond();
  const resolved =
    credential ??
    (credentials ? resolveCredentialForChip({ slug, credentialId, credentials }) : null);

  const displayName = resolved?.name ?? fallbackName ?? slug ?? gt("Credential");
  const digest = resolved ? formatCredentialDigest(resolved) : (fallbackDigest ?? "••••");
  const envVarName = resolved?.envVarName ?? fallbackEnvVar ?? null;
  const revoked = resolved?.revokedAt !== null && resolved !== null;
  const countdownLabel = resolved?.expiresAt
    ? formatTemporaryCredentialCountdownText(gt, resolved.expiresAt, nowMs)
    : null;
  const scopeLabel =
    resolved === null
      ? null
      : resolved.spaceId === null
        ? gt("Global")
        : (() => {
            const title = spacesById?.get(resolved.spaceId)?.title;
            return title ? gt("Space · {space}", { space: title }) : gt("Space");
          })();

  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            data-silan-cred-ref=""
            data-revoked={revoked ? "true" : undefined}
            aria-label={gt("Credential {name} ({digest})", {
              name: displayName,
              digest,
            })}
            className="outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          />
        }
      >
        <KeyRoundIcon aria-hidden="true" className="size-3 shrink-0" strokeWidth={1.6} />
        <span className="truncate">{displayName}</span>
        <span data-silan-mono="" className="text-2xs opacity-80">
          {digest}
        </span>
      </PopoverTrigger>
      <PopoverPopup align="start" side="bottom" sideOffset={6} padding="none">
        <div className="flex w-67 flex-col gap-2 p-3.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-sm font-medium text-foreground">{displayName}</span>
            {revoked ? (
              <span className="shrink-0 text-2xs font-medium text-destructive-foreground">
                <T>Revoked</T>
              </span>
            ) : null}
          </div>
          <div className="space-y-1 leading-4.5 text-muted-foreground">
            {envVarName ? (
              <div>
                <span>{gt("Environment variable:")} </span>
                <span data-silan-mono="" className="text-foreground">
                  {envVarName}
                </span>
              </div>
            ) : null}
            <div>
              <span>{gt("Digest:")} </span>
              <span data-silan-mono="" className="text-foreground">
                {digest}
              </span>
              <span> ({gt("value hidden")})</span>
            </div>
            {scopeLabel ? (
              <div>
                <span>{gt("Available in:")} </span>
                <span className="text-foreground">{scopeLabel}</span>
              </div>
            ) : null}
            {countdownLabel ? (
              <div className="text-silan-ochre-foreground">{countdownLabel}</div>
            ) : null}
          </div>
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <span className="text-muted-foreground">
              <T>Stored locally</T>
            </span>
            <PopoverClose
              render={
                <InlineButton tone="default" render={<Link to="/settings/secrets" />}>
                  <T>Manage in Settings</T>
                </InlineButton>
              }
            />
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function SilanUserMessageText({
  text,
  credentials,
  spacesById,
}: {
  readonly text: string;
  readonly credentials: ReadonlyArray<SilanCredentialSummary>;
  readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
}) {
  const segments = parseCredentialReferenceSegments(text);
  if (segments.length === 1 && segments[0]?.kind === "text") {
    return <>{text}</>;
  }
  return (
    <>
      {segments.map((segment) =>
        segment.kind === "text" ? (
          <span key={`t:${segment.start}`}>{segment.text}</span>
        ) : (
          <SilanCredentialRefChip
            key={`c:${segment.start}:${segment.slug}`}
            slug={segment.slug}
            credentials={credentials}
            spacesById={spacesById}
          />
        ),
      )}
    </>
  );
}
