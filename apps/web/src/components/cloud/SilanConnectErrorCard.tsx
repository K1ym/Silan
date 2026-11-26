import { AlertCircleIcon, WifiOffIcon } from "lucide-react";
import { T, useGT, Var } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";

function SilanStatusCardFrame({
  tone = "neutral",
  icon,
  title,
  children,
  footerLeading,
  footerTrailing,
  className,
}: {
  readonly tone?: "neutral" | "error" | "ok";
  readonly icon: ReactNode;
  readonly title: ReactNode;
  readonly children: ReactNode;
  readonly footerLeading?: ReactNode;
  readonly footerTrailing?: ReactNode;
  readonly className?: string | undefined;
}) {
  return (
    <div
      data-silan-connect-status-card=""
      data-tone={tone}
      className={cn(
        "flex flex-col overflow-hidden rounded-xl bg-background ring-1 ring-inset ring-silan-line",
        className,
      )}
    >
      <div
        className={cn(
          "flex items-center gap-2 border-b border-silan-line px-3.5 py-2.5 text-xs font-medium",
          tone === "error"
            ? "bg-error-surface text-error-foreground"
            : tone === "ok"
              ? "bg-success/10 text-silan-ok-foreground"
              : "bg-silan-mist text-foreground",
        )}
      >
        <span aria-hidden className="shrink-0">
          {icon}
        </span>
        <span className="min-w-0 leading-snug wrap-break-word">{title}</span>
      </div>
      <div className="flex flex-1 flex-col gap-2 px-3.5 py-3 text-xs leading-relaxed text-muted-foreground">
        {children}
      </div>
      {footerLeading || footerTrailing ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-silan-line bg-silan-mist/60 px-3.5 py-2.5">
          <div className="flex items-center gap-2">{footerLeading}</div>
          <div className="flex items-center gap-2">{footerTrailing}</div>
        </div>
      ) : null}
    </div>
  );
}

export function SignInServiceUnreachableCard({
  onUsePairingCode,
  onRetry,
  className,
}: {
  readonly onUsePairingCode?: () => void;
  readonly onRetry: () => void;
  readonly className?: string;
}) {
  const gt = useGT();
  return (
    <SilanStatusCardFrame
      tone="error"
      icon={<AlertCircleIcon className="size-4" />}
      title={gt("Can't reach sign-in service")}
      className={className}
      footerLeading={
        onUsePairingCode ? (
          <button
            type="button"
            onClick={onUsePairingCode}
            className="cursor-pointer text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <T>Use pairing code</T>
          </button>
        ) : null
      }
      footerTrailing={
        <Button size="xs" onClick={onRetry}>
          <T>Retry</T>
        </Button>
      }
    >
      <p className="text-foreground">
        <T>Silan's account service is unreachable right now.</T>
      </p>
      <p>
        <T>Local use still works normally, or you can pair manually.</T>
      </p>
    </SilanStatusCardFrame>
  );
}

export function SecureConnectionFailedCard({
  detail,
  troubleshootingUrl,
  onReconnect,
  reconnecting = false,
  className,
}: {
  readonly detail?: string | null;
  readonly troubleshootingUrl?: string | null;
  readonly onReconnect?: () => void;
  readonly reconnecting?: boolean;
  readonly className?: string;
}) {
  const gt = useGT();
  return (
    <SilanStatusCardFrame
      tone="error"
      icon={<AlertCircleIcon className="size-4" />}
      title={gt("Couldn't establish secure connection")}
      className={className}
      footerLeading={
        troubleshootingUrl ? (
          <a
            href={troubleshootingUrl}
            target="_blank"
            rel="noreferrer"
            className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground hover:underline underline-offset-2"
          >
            <T>Troubleshooting</T>
          </a>
        ) : null
      }
      footerTrailing={
        onReconnect ? (
          <Button size="xs" disabled={reconnecting} onClick={onReconnect}>
            {reconnecting ? gt("Reconnecting…") : gt("Reconnect")}
          </Button>
        ) : null
      }
    >
      <p className="text-foreground">
        <T>Other devices can't reach this computer right now.</T>
      </p>
      <p>
        {detail ||
          gt(
            "A firewall or network restriction may be blocking the connection. Local use is unaffected.",
          )}
      </p>
    </SilanStatusCardFrame>
  );
}

export function DeviceOfflineCard({
  machineName,
  lastSeenLabel,
  onBackToLocal,
  onReconnectNow,
  reconnecting = false,
  className,
}: {
  readonly machineName: string;
  readonly lastSeenLabel?: string | null;
  readonly onBackToLocal?: () => void;
  readonly onReconnectNow?: () => void;
  readonly reconnecting?: boolean;
  readonly className?: string;
}) {
  const gt = useGT();
  return (
    <SilanStatusCardFrame
      tone="neutral"
      icon={<WifiOffIcon className="size-4" />}
      title={gt("Device offline")}
      className={className}
      footerLeading={
        onBackToLocal ? (
          <button
            type="button"
            onClick={onBackToLocal}
            className="cursor-pointer text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <T>Back to this computer</T>
          </button>
        ) : null
      }
      footerTrailing={
        onReconnectNow ? (
          <Button size="xs" disabled={reconnecting} onClick={onReconnectNow}>
            {reconnecting ? gt("Reconnecting…") : gt("Reconnect now")}
          </Button>
        ) : null
      }
    >
      <p className="font-medium text-foreground">
        <T>
          Can't reach "<Var>{machineName}</Var>"
        </T>
      </p>
      <p>
        {lastSeenLabel
          ? gt("Last seen {time}. Make sure it's awake with Silan open.", {
              time: lastSeenLabel,
            })
          : gt("Make sure it's awake with Silan open.")}
      </p>
    </SilanStatusCardFrame>
  );
}
