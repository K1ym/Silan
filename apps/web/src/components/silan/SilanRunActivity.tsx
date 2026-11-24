import type { SilanRunActivity as Activity } from "@t3tools/contracts/silan/protocol";
import { T, useGT } from "gt-react";
import { CheckIcon, ChevronRightIcon, CircleDotIcon, CircleIcon } from "lucide-react";

import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { projectSilanActivity } from "./SilanConversation.logic";

export function SilanRunActivity({
  activity,
  hideBudgetOutcome,
}: {
  readonly activity: readonly Activity[];
  readonly hideBudgetOutcome?: boolean;
}) {
  const { outcomes, inspected, details, recovered } = projectSilanActivity(
    activity,
    hideBudgetOutcome ? { hideBudgetOutcome: true } : undefined,
  );
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      {recovered ? (
        <p className="flex flex-wrap gap-x-2">
          <span className="font-medium">
            <T>Recovered after restart</T>
          </span>
          <span>
            <T>Committed</T>: {recovered.committed}
          </span>
          <span>
            <T>Retried</T>: {recovered.retried}
          </span>
          <span>
            <T>Needs checking</T>: {recovered.unknown}
          </span>
        </p>
      ) : null}
      {inspected.length > 0 ? (
        <p>
          <T>Inspected saved material</T>
          {" · "}
          {inspected.join(", ")}
        </p>
      ) : null}
      {outcomes.length > 0 ? (
        <ul className="space-y-1">
          {outcomes.map((entry, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- persisted receipts append in execution order
            <li key={index}>
              <ActivityOutcome entry={entry} />
            </li>
          ))}
        </ul>
      ) : null}
      {details.length > 0 ? (
        <Collapsible>
          <CollapsibleTrigger render={<Button size="xs" variant="ghost" />}>
            <ChevronRightIcon className="rtl:rotate-180 in-data-panel-open:rotate-90" />
            <T>Tool details</T>
          </CollapsibleTrigger>
          <CollapsiblePanel animate={false}>
            <ul className="space-y-1 py-1 ps-3">
              {details.map((entry, index) => (
                // oxlint-disable-next-line react/no-array-index-key -- persisted receipts append in execution order
                <li key={index}>
                  {entry.kind === "tool" ? (
                    <code>{entry.tool}</code>
                  ) : (
                    <>
                      <span>{entry.name}</span>
                      {" · "}
                      {entry.range ? (
                        <>
                          <T>Byte range</T>
                          {" · "}
                          {entry.range.start}–{entry.range.end}
                        </>
                      ) : (
                        <T>Material information</T>
                      )}
                    </>
                  )}
                </li>
              ))}
            </ul>
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
    </div>
  );
}

function ActivityOutcome({
  entry,
}: {
  readonly entry: Exclude<Activity, { kind: "inspection" | "recovery" }>;
}) {
  const gt = useGT();
  switch (entry.kind) {
    case "plan": {
      const statuses = {
        pending: { icon: CircleIcon, label: gt("Pending") },
        in_progress: { icon: CircleDotIcon, label: gt("In progress") },
        done: { icon: CheckIcon, label: gt("Done") },
      };
      return (
        <ol aria-label={gt("Run plan")} className="space-y-0.5">
          {entry.steps.map(({ step, status }, index) => {
            const { icon: Icon, label } = statuses[status];
            return (
              // oxlint-disable-next-line react/no-array-index-key -- steps form an ordered checklist and can repeat
              <li key={index} className="flex items-baseline gap-1.5">
                <Icon aria-hidden="true" className="size-3 shrink-0 self-center" />
                <span className="sr-only">{label} </span>
                <span>{step}</span>
              </li>
            );
          })}
        </ol>
      );
    }
    case "subtask":
      return entry.status === "completed" ? gt("Subtask completed") : gt("Subtask failed");
    case "budget":
      return gt("The response reached its generation limit.");
    case "title":
      return (
        <>
          <T>Conversation renamed</T>
          {" · "}
          {entry.title}
        </>
      );
    case "understanding":
      return {
        record: gt("Understanding recorded"),
        revise: gt("Understanding revised"),
        retract: gt("Understanding retracted"),
        proposeRule: gt("Working default updated"),
        block: gt("Inference blocked"),
        unblock: gt("Inference unblocked"),
      }[entry.action];
    case "memory":
      if (entry.action === "revise") return <T>Memory revised</T>;
      return entry.memoryKind === "commemorative" ? <T>Remembrance saved</T> : <T>Memory saved</T>;
    case "matter": {
      const action = {
        create: gt("Matter created"),
        revise: gt("Matter revised"),
        confirm: gt("Matter confirmed"),
        pause: gt("Matter paused"),
        complete: gt("Matter completed"),
        abandon: gt("Matter abandoned"),
        reopen: gt("Matter reopened"),
      }[entry.action];
      return (
        <>
          {action}
          {" · "}
          {entry.title}
        </>
      );
    }
    case "note":
      return entry.tool === "createNote" ? <T>Note created</T> : <T>Added to note</T>;
    case "bot":
      return (
        <>
          <T>Drafted bot</T>
          {" · "}
          {entry.name}
        </>
      );
    case "tool":
      return (
        <span className="text-destructive">
          <T>Tool failed</T>
          {" · "}
          <code>{entry.tool}</code>
          {" · "}
          <code>{entry.error}</code>
        </span>
      );
  }
}
