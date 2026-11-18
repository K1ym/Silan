import { useAtomValue } from "@effect/atom-react";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type {
  AliceConversationId,
  AliceConversationMessage,
  AliceMessageId,
  AliceUnderstanding,
  AliceUnderstandingScope,
} from "@t3tools/contracts/alice/domain";
import type { AliceUnderstandingChange } from "@t3tools/contracts/alice/protocol";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { alice } from "../../state/alice";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { Textarea } from "../ui/textarea";

interface UnderstandingPanelProps {
  readonly environmentId: EnvironmentId;
  readonly conversationId: AliceConversationId;
  readonly messages: ReadonlyArray<AliceConversationMessage>;
  readonly editable: boolean;
}

interface UnderstandingDraft {
  readonly previous: AliceUnderstanding | null;
  readonly text: string;
  readonly scope: AliceUnderstandingScope;
  readonly sourceMessageId: AliceMessageId | null;
}

export function UnderstandingPanel({
  open,
  onOpenChange,
  ...props
}: UnderstandingPanelProps & {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetPopup aria-label={gt("Current understanding")}>
        <SheetHeader>
          <SheetTitle>
            <T>Current understanding</T>
          </SheetTitle>
        </SheetHeader>
        <UnderstandingEntries {...props} />
      </SheetPopup>
    </Sheet>
  );
}

function UnderstandingEntries({
  environmentId,
  conversationId,
  messages,
  editable,
}: UnderstandingPanelProps) {
  const gt = useGT();
  const [before, setBefore] = useState<number | null>(null);
  const query = useEnvironmentQuery(alice.understandingAtom(environmentId, conversationId, before));
  const permitted = useAtomValue(alice.mutateUnderstanding.permissionAtom(environmentId));
  const mutate = useAtomCommand(alice.mutateUnderstanding, { reportFailure: false });
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [draft, setDraft] = useState<UnderstandingDraft | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  const lastCommand = useRef<{ key: string; id: CommandId } | null>(null);
  const canEdit = editable && permitted;
  const scopes = {
    conversation: gt("This conversation"),
    owner: gt("All Alice conversations"),
  };
  const origins = {
    userStated: gt("Stated by you"),
    aliceInferred: gt("Inferred by Alice"),
    thirdPartyClaim: gt("Third-party claim"),
  };
  const statuses = {
    active: gt("Active"),
    candidate: gt("Candidate"),
    superseded: gt("Superseded"),
    retracted: gt("Retracted"),
    paused: gt("Paused"),
  };

  async function submit(change: AliceUnderstandingChange) {
    if (!canEdit || submitting) return;
    const key = JSON.stringify(change);
    if (lastCommand.current?.key !== key) {
      lastCommand.current = { key, id: CommandId.make(randomUUID()) };
    }
    setSubmitting(true);
    setFailed(false);
    const result = await mutate({
      environmentId,
      input: { conversationId, commandId: lastCommand.current.id, change },
    });
    setSubmitting(false);
    if (result._tag === "Failure") {
      setFailed(true);
      query.refresh();
      return;
    }
    lastCommand.current = null;
    setDraft(null);
    setBefore(null);
    if (before === null) query.refresh();
  }

  function edit(previous: AliceUnderstanding | null) {
    setFailed(false);
    setDraft({
      previous,
      text: previous?.text ?? "",
      scope: previous?.scope ?? "conversation",
      sourceMessageId: null,
    });
  }

  const sources = messages
    .filter((message) => message.lifecycle === "active")
    .map((message) => ({
      value: message.id,
      label: message.content.length > 90 ? message.content.slice(0, 90) + "…" : message.content,
    }));

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="space-y-4 px-4 pb-4">
        {canEdit && draft === null && sources.length > 0 ? (
          <Button size="sm" variant="outline" disabled={submitting} onClick={() => edit(null)}>
            <T>Record understanding</T>
          </Button>
        ) : null}
        {canEdit && draft ? (
          <form
            className="flex flex-col gap-3 rounded-lg border border-border p-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!draft.sourceMessageId || !draft.text.trim()) return;
              const details = {
                text: draft.text.trim(),
                scope: draft.scope,
                sourceMessageId: draft.sourceMessageId,
                origin: "userStated" as const,
              };
              void submit(
                draft.previous
                  ? {
                      action: "revise",
                      understandingId: draft.previous.id,
                      expectedRevision: draft.previous.revision,
                      ...details,
                    }
                  : { action: "record", ...details },
              );
            }}
          >
            <label className="flex flex-col gap-1.5 text-sm">
              <T>Understanding</T>
              <Textarea
                value={draft.text}
                required
                maxLength={400}
                disabled={submitting}
                onChange={(event) => setDraft({ ...draft, text: event.target.value })}
              />
            </label>
            <Select
              items={Object.entries(scopes).map(([value, label]) => ({ value, label }))}
              value={draft.scope}
              disabled={submitting}
              onValueChange={(scope) => {
                if (scope === "conversation" || scope === "owner") setDraft({ ...draft, scope });
              }}
            >
              <SelectTrigger size="sm" aria-label={gt("Applies to")}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="conversation">{scopes.conversation}</SelectItem>
                <SelectItem value="owner">{scopes.owner}</SelectItem>
              </SelectPopup>
            </Select>
            <Select
              items={sources}
              value={draft.sourceMessageId}
              disabled={submitting}
              onValueChange={(sourceMessageId) => setDraft({ ...draft, sourceMessageId })}
            >
              <SelectTrigger size="sm" aria-label={gt("Source message")}>
                <SelectValue placeholder={gt("Choose a source message")} />
              </SelectTrigger>
              <SelectPopup>
                {sources.map(({ value, label }) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <div className="flex gap-2">
              <Button
                size="sm"
                type="submit"
                disabled={submitting || !draft.sourceMessageId || !draft.text.trim()}
              >
                <T>Save</T>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                type="button"
                disabled={submitting}
                onClick={() => setDraft(null)}
              >
                <T>Cancel</T>
              </Button>
            </div>
          </form>
        ) : null}
        {failed ? (
          <p role="alert" className="text-sm text-destructive">
            <T>Could not update understanding.</T>
          </p>
        ) : null}
        {query.error ? (
          <Button size="sm" variant="outline" onClick={query.refresh}>
            <T>Could not load understandings. Try again</T>
          </Button>
        ) : query.data === null ? (
          <p role="status" className="text-sm text-muted-foreground">
            <T>Loading understandings…</T>
          </p>
        ) : query.data.entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <T>No understandings on this page.</T>
          </p>
        ) : null}
        <ul className="space-y-3">
          {query.data?.entries.map(({ understanding, experience }) => {
            const { id, revision, text, scope, origin, status } = understanding;
            const target = { understandingId: id, expectedRevision: revision };
            return (
              <li key={id} className="space-y-2 rounded-lg border border-border p-3 text-sm">
                <p className="wrap-break-word whitespace-pre-wrap">{text}</p>
                <p className="text-xs text-muted-foreground">
                  {scopes[scope]} · {origins[origin]} · {statuses[status]}
                </p>
                <details className="text-xs text-muted-foreground">
                  <summary className="cursor-pointer">
                    <T>Source message</T>
                  </summary>
                  <blockquote className="mt-1 wrap-break-word whitespace-pre-wrap">
                    {experience.excerpt}
                  </blockquote>
                  <time dateTime={experience.occurredAt}>
                    {formatDayAwareTimestamp(experience.occurredAt, timestampFormat)}
                  </time>
                </details>
                {canEdit &&
                (status === "active" || status === "candidate" || status === "paused") ? (
                  <div className="flex flex-wrap gap-1">
                    {status === "candidate" ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={submitting || draft !== null}
                        onClick={() => void submit({ action: "revise", confirm: true, ...target })}
                      >
                        <T>Confirm</T>
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={submitting || draft !== null || sources.length === 0}
                      onClick={() => edit(understanding)}
                    >
                      <T>Revise</T>
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={submitting || draft !== null}
                      onClick={() => void submit({ action: "retract", ...target })}
                    >
                      <T>Retract</T>
                    </Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
        {before !== null || query.data?.nextCursor ? (
          <div className="flex justify-between gap-2">
            {before !== null ? (
              <Button
                size="sm"
                variant="outline"
                disabled={submitting}
                onClick={() => setBefore(null)}
              >
                <T>Newest</T>
              </Button>
            ) : null}
            {query.data?.nextCursor ? (
              <Button
                size="sm"
                variant="outline"
                disabled={submitting}
                onClick={() => setBefore(query.data?.nextCursor ?? null)}
              >
                <T>Older</T>
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </ScrollArea>
  );
}
