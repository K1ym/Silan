import type { DetectedSecretMatch } from "@t3tools/shared/secretDetector";
import { Link } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";

import { Button, InlineButton } from "../../../components/ui/button";
import { findCredentialServiceRotationLink } from "./silanChatCredentials.logic";
import "./silanChatCredentials.css";

export function SilanPostSendSecretNotice({
  matches,
  onDismiss,
}: {
  readonly matches: ReadonlyArray<DetectedSecretMatch>;
  readonly onDismiss?: (() => void) | undefined;
}) {
  const gt = useGT();
  const primary = matches[0];
  if (!primary) return null;
  const rotationLink = findCredentialServiceRotationLink(primary.serviceKind);

  return (
    <div
      role="status"
      data-silan-post-send-secret-notice=""
      className="flex w-full flex-col gap-2.5 px-3.5 py-3 text-xs leading-5 text-foreground"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-destructive-foreground">
          {matches.length > 1
            ? gt("Sent message contains possible secrets ({count})", { count: matches.length })
            : gt("Sent message contains a possible {kind}", { kind: primary.label })}
        </span>
        <span className="inline-flex items-center gap-2 text-muted-foreground">
          <span data-silan-mono="" className="text-2xs">
            {primary.previewHint}
          </span>
          <span>·</span>
          <span>
            <T>Sent · cannot be recalled</T>
          </span>
        </span>
      </div>
      <p className="text-muted-foreground">
        <T>
          This message has already been sent to the model provider and cannot be recalled. Rotate
          this secret at the provider right away, then save the new value in Credentials settings.
        </T>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {rotationLink ? (
          <Button
            variant="secondary"
            size="xs"
            render={<a href={rotationLink.url} target="_blank" rel="noopener noreferrer" />}
          >
            <T>
              Rotate on <Var>{rotationLink.vendor}</Var>
            </T>
            <ArrowUpRightIcon aria-hidden="true" className="size-3" />
          </Button>
        ) : null}
        <Button variant="default" size="xs" render={<Link to="/settings/secrets" />}>
          <T>Save new value in Settings</T>
        </Button>
        {onDismiss ? (
          <InlineButton tone="muted" onClick={onDismiss}>
            <T>Dismiss</T>
          </InlineButton>
        ) : null}
      </div>
    </div>
  );
}
