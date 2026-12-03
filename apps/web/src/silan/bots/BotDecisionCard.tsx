import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanBotDecision } from "@t3tools/contracts/silan/bots";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { useGT } from "gt-react";
import { ShieldAlertIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Kbd } from "../../components/ui/kbd";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { workAskKeyboardAction } from "../chat/thinking/WorkApproval.logic";
import { silanBots } from "./botOperations";

export function BotDecisionCardView({
  decision,
  botName,
  timestamp,
  pending,
  onApprove,
  onDeny,
}: {
  readonly decision: Pick<SilanBotDecision, "id" | "prompt" | "reason">;
  readonly botName: string;
  readonly timestamp: string | null;
  readonly pending: boolean;
  readonly onApprove: () => void;
  readonly onDeny: () => void;
}) {
  const gt = useGT();
  const [focusScope, setFocusScope] = useState<"none" | "card" | "child">("none");
  return (
    <div
      tabIndex={0}
      data-testid={`bot-decision-card-${decision.id}`}
      onFocus={(event) => {
        setFocusScope(event.target === event.currentTarget ? "card" : "child");
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocusScope("none");
        }
      }}
      onKeyDown={(event) => {
        const target = event.target;
        const action = workAskKeyboardAction({
          key: event.key,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
          isComposing: event.nativeEvent.isComposing,
          onInteractiveChild:
            target !== event.currentTarget &&
            target instanceof HTMLElement &&
            target.closest("button, a, input, textarea, select, [role='button']") !== null,
          canPrimary: !pending,
          canSecondary: !pending,
        });
        if (action === null) return;
        event.preventDefault();
        if (action === "primary") {
          onApprove();
        } else {
          event.stopPropagation();
          onDeny();
        }
      }}
      className="flex flex-col gap-2.5 rounded-xl border border-warning/50 bg-warning/8 p-3.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-warning-foreground">
          <ShieldAlertIcon className="size-3.5" />
          {gt("Needs approval · {name}", { name: botName })}
        </span>
        {timestamp ? (
          <span data-silan-mono="" className="text-2xs text-muted-foreground">
            {timestamp}
          </span>
        ) : null}
      </div>
      <p className="text-sm text-foreground">{decision.prompt}</p>
      {decision.reason ? <p className="text-xs text-muted-foreground">{decision.reason}</p> : null}
      <div className="flex items-center justify-end gap-2 pt-1">
        <Button size="xs" variant="secondary" disabled={pending} onClick={onDeny}>
          {gt("Deny", { $context: "silan decision deny" })}
          {focusScope !== "none" ? <Kbd aria-hidden="true">Esc</Kbd> : null}
        </Button>
        <Button size="xs" variant="default" disabled={pending} onClick={onApprove}>
          {gt("Allow")}
          {focusScope === "card" ? <Kbd aria-hidden="true">⏎</Kbd> : null}
        </Button>
      </div>
    </div>
  );
}

export function BotDecisionCard({
  environmentId,
  botName,
  decision,
}: {
  readonly environmentId: EnvironmentId;
  readonly botName: string;
  readonly decision: SilanBotDecision;
}) {
  const timestampFormat = useEnvironmentSettings(environmentId, (s) => s.timestampFormat);
  const decide = useAtomCommand(silanBots.decideBotRequest);
  const [pending, setPending] = useState(false);

  const handleVerdict = async (verdict: "approve" | "deny") => {
    if (pending) return;
    setPending(true);
    await decide({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        decisionId: decision.id,
        decision: verdict,
      },
    });
    setPending(false);
  };

  return (
    <BotDecisionCardView
      decision={decision}
      botName={botName}
      timestamp={formatDayAwareTimestamp(decision.createdAt, timestampFormat)}
      pending={pending}
      onApprove={() => void handleVerdict("approve")}
      onDeny={() => void handleVerdict("deny")}
    />
  );
}
