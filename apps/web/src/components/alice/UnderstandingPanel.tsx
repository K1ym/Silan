import { useAtomValue } from "@effect/atom-react";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type {
  AliceConversationId,
  AliceConversationMessage,
  AliceMessageId,
  AliceUnderstanding,
  AliceUnderstandingScope,
} from "@t3tools/contracts/alice/domain";
import { workingRuleParts } from "@t3tools/contracts/alice/domain";
import type {
  AliceUnderstandingChange,
  AliceListUnderstandingResult,
} from "@t3tools/contracts/alice/protocol";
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
import { AliceWorkspacePanel } from "./AliceWorkspacePanel";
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
  onClose,
  ...props
}: UnderstandingPanelProps & {
  readonly onClose: () => void;
}) {
  const gt = useGT();
  return (
    <AliceWorkspacePanel title={gt("Current understanding")} onClose={onClose}>
      <UnderstandingEntries {...props} />
    </AliceWorkspacePanel>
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

  const artifacts = {
    reply: gt("Reply"),
    document: gt("Document"),
    statusDraft: gt("Status draft"),
    code: gt("Code"),
  };
  const dimensions = { format: gt("Format"), length: gt("Length"), language: gt("Language") };
  const values = {
    bullets: gt("Bullets"),
    paragraphs: gt("Paragraphs"),
    table: gt("Table"),
    brief: gt("Brief"),
    standard: gt("Standard"),
    detailed: gt("Detailed"),
    zh: gt("Chinese"),
    en: gt("English"),
    match: gt("Match the conversation"),
  };
  const sections: {
    key: string;
    title: string | null;
    entries: AliceListUnderstandingResult["entries"][number][];
  }[] = [
    { key: "working", title: gt("Working defaults"), entries: [] },
    { key: "review", title: gt("Needs your review"), entries: [] },
    { key: "blocked", title: gt("Blocked inferences"), entries: [] },
    { key: "understanding", title: null, entries: [] },
  ];
  const [working, review, blocked, understanding] = sections;
  for (const entry of query.data?.entries ?? []) {
    const entrySection = entry.blocked
      ? blocked
      : entry.understanding.ruleKey
        ? working
        : entry.understanding.status === "candidate"
          ? review
          : understanding;
    entrySection?.entries.push(entry);
  }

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
        {sections.map(({ key, title, entries }) =>
          entries.length ? (
            <section key={key} className="space-y-2">
              {title ? <h3 className="text-sm font-medium">{title}</h3> : null}
              <ul className="space-y-2">
                {entries.map(
                  ({ understanding, experience, supportingExperience, blocked, expired }) => {
                    const {
                      id,
                      revision,
                      text,
                      scope,
                      origin,
                      status,
                      confirmed,
                      expiresAt,
                      ruleKey,
                      ruleValue,
                    } = understanding;
                    const target = { understandingId: id, expectedRevision: revision };
                    const rule = ruleKey && ruleValue ? workingRuleParts(ruleKey) : undefined;
                    const actionsDisabled = submitting || draft !== null;
                    const canCorrect = status !== "superseded" && status !== "retracted";
                    const canAdopt =
                      status === "candidate" ||
                      (rule &&
                        status === "active" &&
                        !confirmed &&
                        origin === "aliceInferred" &&
                        !expired);
                    return (
                      <li
                        key={id}
                        className="space-y-1.5 rounded-lg border border-border p-3 text-sm"
                      >
                        <p className="wrap-break-word whitespace-pre-wrap">
                          {rule && ruleValue ? (
                            <>
                              {artifacts[rule.artifact]} · {dimensions[rule.dimension]} ·{" "}
                              {values[ruleValue]}
                            </>
                          ) : (
                            text
                          )}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {scopes[scope]} · {confirmed ? gt("Adopted by you") : origins[origin]} ·{" "}
                          {blocked ? gt("Blocked") : expired ? gt("Expired") : statuses[status]}
                        </p>
                        {expiresAt && !expired && status === "active" && !blocked ? (
                          <p className="text-xs text-muted-foreground">
                            <T>Expires</T>{" "}
                            <time dateTime={expiresAt}>
                              {formatDayAwareTimestamp(expiresAt, timestampFormat)}
                            </time>
                          </p>
                        ) : null}
                        <details className="text-xs text-muted-foreground">
                          <summary className="cursor-pointer">
                            <T>Source message</T>
                          </summary>
                          {(supportingExperience
                            ? [experience, supportingExperience]
                            : [experience]
                          ).map((source) => (
                            <div key={source.id} className="mt-1">
                              <blockquote className="wrap-break-word whitespace-pre-wrap">
                                {source.excerpt}
                              </blockquote>
                              <time dateTime={source.occurredAt}>
                                {formatDayAwareTimestamp(source.occurredAt, timestampFormat)}
                              </time>
                            </div>
                          ))}
                        </details>
                        {canEdit && (canCorrect || blocked) ? (
                          <div className="flex flex-wrap gap-1">
                            {blocked ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={actionsDisabled}
                                onClick={() => void submit({ action: "unblock", ...target })}
                              >
                                <T>Unblock</T>
                              </Button>
                            ) : (
                              <>
                                {canAdopt ? (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={actionsDisabled}
                                    onClick={() =>
                                      void submit({ action: "revise", confirm: true, ...target })
                                    }
                                  >
                                    <T>Adopt</T>
                                  </Button>
                                ) : null}
                                {!rule && status !== "candidate" ? (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={actionsDisabled || sources.length === 0}
                                    onClick={() => edit(understanding)}
                                  >
                                    <T>Revise</T>
                                  </Button>
                                ) : null}
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={actionsDisabled}
                                  onClick={() => void submit({ action: "retract", ...target })}
                                >
                                  <T>Retract</T>
                                </Button>
                                {rule ||
                                understanding.inferenceCategory ||
                                status === "candidate" ? (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={actionsDisabled}
                                    onClick={() => void submit({ action: "block", ...target })}
                                  >
                                    <T>Don’t infer this</T>
                                  </Button>
                                ) : null}
                              </>
                            )}
                          </div>
                        ) : null}
                      </li>
                    );
                  },
                )}
              </ul>
            </section>
          ) : null,
        )}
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
