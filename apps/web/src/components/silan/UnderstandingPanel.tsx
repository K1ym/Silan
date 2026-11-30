import { useAtomValue } from "@effect/atom-react";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type {
  SilanConversationId,
  SilanConversationMessage,
  SilanMessageId,
  SilanUnderstanding,
  SilanUnderstandingScope,
} from "@t3tools/contracts/silan/domain";
import { workingRuleParts } from "@t3tools/contracts/silan/domain";
import type {
  SilanUnderstandingChange,
  SilanListUnderstandingResult,
} from "@t3tools/contracts/silan/protocol";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { silan } from "../../state/silan";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { SilanEmptyIllustration } from "../../silan/silanEmptyIllustration";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import {
  SilanPaper,
  SilanPaperCallout,
  SilanPaperCard,
  SilanPaperQuote,
  SilanPaperSection,
} from "./SilanPaper";
import { SilanWorkspacePanel } from "./SilanWorkspacePanel";

interface UnderstandingPanelProps {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId;
  readonly messages: ReadonlyArray<SilanConversationMessage>;
  readonly editable: boolean;
}

interface UnderstandingDraft {
  readonly previous: SilanUnderstanding | null;
  readonly text: string;
  readonly scope: SilanUnderstandingScope;
  readonly sourceMessageId: SilanMessageId | null;
}

export function UnderstandingPanel({
  onClose,
  ...props
}: UnderstandingPanelProps & {
  readonly onClose: () => void;
}) {
  const gt = useGT();
  return (
    <SilanWorkspacePanel title={gt("Current understanding")} onClose={onClose}>
      <UnderstandingEntries {...props} />
    </SilanWorkspacePanel>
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
  const query = useEnvironmentQuery(silan.understandingAtom(environmentId, conversationId, before));
  const permitted = useAtomValue(silan.mutateUnderstanding.permissionAtom(environmentId));
  const mutate = useAtomCommand(silan.mutateUnderstanding, { reportFailure: false });
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [draft, setDraft] = useState<UnderstandingDraft | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  const lastCommand = useRef<{ key: string; id: CommandId } | null>(null);
  const canEdit = editable && permitted;
  const scopes = {
    conversation: gt("This conversation"),
    owner: gt("All Silan conversations"),
  };
  const origins = {
    userStated: gt("Stated by you"),
    silanInferred: gt("Inferred by Silan"),
    thirdPartyClaim: gt("Third-party claim"),
  };
  const statuses = {
    active: gt("Active"),
    candidate: gt("Candidate"),
    superseded: gt("Superseded"),
    retracted: gt("Retracted"),
    paused: gt("Paused"),
  };

  async function submit(change: SilanUnderstandingChange) {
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

  function edit(previous: SilanUnderstanding | null) {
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
    entries: SilanListUnderstandingResult["entries"][number][];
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
      <SilanPaper width="panel" className="space-y-6">
        {canEdit && draft === null && sources.length > 0 ? (
          <Button size="sm" variant="outline" disabled={submitting} onClick={() => edit(null)}>
            <T>Record understanding</T>
          </Button>
        ) : null}
        {canEdit && draft ? (
          <SilanPaperCard variant="paper" compact>
            <form
              className="flex flex-col gap-3"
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
          </SilanPaperCard>
        ) : null}
        {failed ? (
          <SilanPaperCallout tone="danger" role="alert">
            <T>Could not update understanding.</T>
          </SilanPaperCallout>
        ) : null}
        {query.error ? (
          <SilanPaperCallout
            tone="danger"
            actions={
              <Button size="xs" variant="outline" onClick={query.refresh}>
                <T>Could not load understandings. Try again</T>
              </Button>
            }
          >
            <T>Could not load understandings. Try again</T>
          </SilanPaperCallout>
        ) : query.data === null ? (
          <p role="status" className="text-sm text-muted-foreground">
            <T>Loading understandings…</T>
          </p>
        ) : query.data.entries.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <SilanEmptyIllustration id="no-memories" maxWidthPx={164} />
            <p className="text-sm text-muted-foreground">
              <T>No understandings on this page.</T>
            </p>
          </div>
        ) : null}
        {sections.map(({ key, title, entries }) =>
          entries.length ? (
            <SilanPaperSection
              key={key}
              compact
              headingLevel="h3"
              title={title}
              meta={title ? entries.length : undefined}
            >
              <ul className="space-y-3">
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
                        origin === "silanInferred" &&
                        !expired);
                    return (
                      <SilanPaperCard
                        key={id}
                        as="li"
                        compact
                        variant={status === "candidate" && !blocked ? "ask" : "mist"}
                        className="space-y-2"
                      >
                        <p
                          data-silan-paper-prose=""
                          className="wrap-break-word whitespace-pre-wrap text-foreground"
                        >
                          {rule && ruleValue ? (
                            <>
                              {artifacts[rule.artifact]} · {dimensions[rule.dimension]} ·{" "}
                              {values[ruleValue]}
                            </>
                          ) : (
                            text
                          )}
                        </p>
                        <p className="text-xs leading-4 text-muted-foreground">
                          {scopes[scope]} · {confirmed ? gt("Adopted by you") : origins[origin]} ·{" "}
                          {blocked ? gt("Blocked") : expired ? gt("Expired") : statuses[status]}
                        </p>
                        {expiresAt && !expired && status === "active" && !blocked ? (
                          <p className="text-xs leading-4 text-muted-foreground">
                            <T>Expires</T>{" "}
                            <time dateTime={expiresAt}>
                              {formatDayAwareTimestamp(expiresAt, timestampFormat)}
                            </time>
                          </p>
                        ) : null}
                        <details className="text-xs text-muted-foreground">
                          <summary className="cursor-pointer select-none">
                            <T>Source message</T>
                          </summary>
                          <div className="mt-2 space-y-2">
                            {(supportingExperience
                              ? [experience, supportingExperience]
                              : [experience]
                            ).map((source) => (
                              <SilanPaperQuote
                                key={source.id}
                                tone={origin === "thirdPartyClaim" ? "neutral" : "ochre"}
                                meta={
                                  <time dateTime={source.occurredAt}>
                                    {formatDayAwareTimestamp(source.occurredAt, timestampFormat)}
                                  </time>
                                }
                              >
                                {source.excerpt}
                              </SilanPaperQuote>
                            ))}
                          </div>
                        </details>
                        {canEdit && (canCorrect || blocked) ? (
                          <div className="flex flex-wrap gap-1 pt-0.5">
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
                      </SilanPaperCard>
                    );
                  },
                )}
              </ul>
            </SilanPaperSection>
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
      </SilanPaper>
    </ScrollArea>
  );
}
